import React, { useRef } from "react";
import { ACCEPT as DRAWING_FILES } from "../../services/drawingFiles.js";
import { AppIcon } from "../ui/AppIcon.jsx";
import { Button, Dialog } from "../ui/Controls.jsx";

function ImportOption({ label, formats, accept, multiple = false, onFiles }) {
  const input = useRef(null);
  return (
    <>
      <Button className="w-full text-left" onClick={() => input.current?.click()}>
        <span className="flex w-full items-center justify-between gap-3">
          <span className="grid gap-0.5">
            <span>{label}</span>
            <span className="text-ui-xs font-normal text-text-secondary">{formats}</span>
          </span>
          <AppIcon name="chevronRight" size={16} className="shrink-0" />
        </span>
      </Button>
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        aria-label={label}
        hidden
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files);
          event.currentTarget.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}

export default function ProjectImportDialog({ onClose, drawings, building, logs, template }) {
  const choose = (importFiles) => (files) => {
    onClose();
    importFiles(files);
  };
  return (
    <Dialog open onClose={onClose} title="Import into project" className="max-w-sm!">
      <div className="grid gap-2">
        <ImportOption label="Floor drawings" formats="PNG / JPG / PDF" accept={DRAWING_FILES} multiple onFiles={choose(drawings)} />
        <ImportOption label="Building Excel" formats="XLSX" accept=".xlsx" onFiles={choose(([file]) => building(file))} />
        <ImportOption label="Network logs" formats="ZIP / CSV / XLSX" accept=".zip,.csv,.xlsx" onFiles={choose(([file]) => logs(file))} />
        {template && (
          <button type="button" className="justify-self-start text-ui-sm" onClick={template} data-building-template>
            Download the building Excel example template
          </button>
        )}
      </div>
    </Dialog>
  );
}
