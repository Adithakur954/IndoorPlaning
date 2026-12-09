//! Pure wall endpoint proximity kernel. Coordinates and thresholds are supplied
//! by the existing Python pipeline; no detection or geometry policy lives here.
use serde::{Deserialize, Serialize};
use std::io::{self, Read};

#[derive(Deserialize)]
struct Request {
    walls: Vec<[[f64; 2]; 2]>,
    tolerance: f64,
}
#[derive(Serialize)]
struct Response {
    joined: Vec<[bool; 2]>,
}

fn distance(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let length = dx * dx + dy * dy;
    let t = if length > 0.0 {
        ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length
    } else {
        0.0
    }
    .clamp(0.0, 1.0);
    (p[0] - a[0] - t * dx).hypot(p[1] - a[1] - t * dy)
}
fn joined(request: &Request) -> Vec<[bool; 2]> {
    request
        .walls
        .iter()
        .enumerate()
        .map(|(i, wall)| {
            wall.map(|p| {
                request.walls.iter().enumerate().any(|(j, other)| {
                    i != j && distance(p, other[0], other[1]) <= request.tolerance
                })
            })
        })
        .collect()
}
fn main() {
    let result = (|| -> Result<Response, Box<dyn std::error::Error>> {
        let mut input = String::new();
        io::stdin().read_to_string(&mut input)?;
        let request: Request = serde_json::from_str(&input)?;
        if !request.tolerance.is_finite()
            || request.tolerance < 0.0
            || request.walls.len() > 100_000
            || request
                .walls
                .iter()
                .flatten()
                .flatten()
                .any(|v| !v.is_finite())
        {
            return Err("Invalid geometry request".into());
        }
        Ok(Response {
            joined: joined(&request),
        })
    })();
    match result {
        Ok(response) => println!("{}", serde_json::to_string(&response).unwrap()),
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(1);
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn endpoints_and_degenerate_segments() {
        let request = Request {
            walls: vec![
                [[0., 0.], [10., 0.]],
                [[10., 0.], [10., 8.]],
                [[4., 0.], [4., 0.]],
            ],
            tolerance: 0.,
        };
        assert_eq!(
            joined(&request),
            vec![[false, true], [true, false], [true, true]]
        );
        assert_eq!(distance([5., 3.], [0., 0.], [10., 0.]), 3.);
        assert_eq!(distance([12., 0.], [0., 0.], [10., 0.]), 2.);
    }
    #[test]
    fn tolerance_and_self_exclusion() {
        assert_eq!(
            joined(&Request {
                walls: vec![[[0., 0.], [1., 0.]]],
                tolerance: 10.
            }),
            vec![[false, false]]
        );
        assert_eq!(
            joined(&Request {
                walls: vec![[[0., 0.], [1., 0.]], [[1.5, 0.], [2., 0.]]],
                tolerance: 0.5
            }),
            vec![[false, true], [true, false]]
        );
    }
}
