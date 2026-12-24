import React, { useEffect, useId, useRef, useState } from "react";
import { AppIcon } from "../ui/AppIcon.jsx";
import { Button, Dialog, Input } from "../ui/Controls.jsx";

export default function RenameFloorDialog({ floor, onRename, onSettings, onClose }) {
  const [name, setName] = useState(floor.name ?? "");
  const formId = useId();
  const nameInput = useRef(null);

  useEffect(() => {
    nameInput.current.focus();
    nameInput.current.select();
  }, []);

  const submit = (event) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName) onRename(trimmedName);
  };

  return (
    <Dialog open title="Rename floor" onClose={onClose} className="max-w-sm!"
      footer={<>
        <Button onClick={onSettings} className="mr-auto">
          <AppIcon name="settings" size={16} /> Settings
        </Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" form={formId} variant="primary" disabled={!name.trim()}>Save</Button>
      </>}
    >
      <form id={formId} onSubmit={submit}>
        <label className="grid gap-1 text-ui-sm font-semibold">
          Floor name
          <Input ref={nameInput} value={name} onChange={(event) => setName(event.target.value)} required />
        </label>
      </form>
    </Dialog>
  );
}
