//! WebAssembly exports. JavaScript writes the JSON request into memory from
//! `rf_alloc`, calls `rf_call`, reads `rf_result_len` bytes from
//! `rf_result_ptr`, then frees the request with `rf_free`. Long runs report
//! progress through the imported `env.rf_progress(evaluated)`.

use std::cell::RefCell;

thread_local! {
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[link(wasm_import_module = "env")]
extern "C" {
    fn rf_progress(done: u32);
}

pub fn progress(done: usize) {
    // SAFETY: an imported function with no memory arguments
    unsafe { rf_progress(u32::try_from(done).unwrap_or(u32::MAX)) }
}

#[no_mangle]
pub extern "C" fn rf_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` and `len` must come from one `rf_alloc` call.
#[no_mangle]
pub unsafe extern "C" fn rf_free(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
}

/// # Safety
/// `ptr` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn rf_call(ptr: *const u8, len: usize) -> usize {
    let input = std::slice::from_raw_parts(ptr, len);
    let out = crate::handle_json(input);
    RESULT.with(|r| {
        *r.borrow_mut() = out;
        r.borrow().len()
    })
}

#[no_mangle]
pub extern "C" fn rf_result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn rf_result_len() -> usize {
    RESULT.with(|r| r.borrow().len())
}
