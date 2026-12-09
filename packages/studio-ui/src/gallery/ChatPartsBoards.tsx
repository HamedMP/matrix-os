import { useState } from "react";
import { AttachmentChip } from "../components/attachment";
import { Composer } from "../components/chat";
import { Board, Row } from "./Board";

/** Chat parts added after the first library pass: composer attachments. */
export function ChatPartsBoards({ notify }: { notify(message: string): void }) {
  const [files, setFiles] = useState(["reconnect.log", "screenshot.png"]);
  const [draft, setDraft] = useState("");
  return (
    <div className="grid grid-cols-3 gap-6">
      <Board title="Composer · attachments" node="3034:634" note="Files added with the paperclip, paste or drop sit above the text. Uploading shows the spinner, failed the failed text; × removes. Send works with files alone." className="col-span-3">
        <Row>
          <AttachmentChip name="reconnect.log" meta="48 KB" state="uploading" />
          <AttachmentChip name="screenshot.png" meta="1.2 MB" image onRemove={() => notify("remove")} />
          <AttachmentChip name="spend.csv" meta="88 KB" state="failed" onRemove={() => notify("remove")} />
        </Row>
        <Composer
          value={draft}
          onChange={setDraft}
          onSend={() => { notify(`send: ${draft} + ${files.length} files`); setDraft(""); setFiles([]); }}
          onAttach={() => setFiles((list) => [...list, `notes-${list.length + 1}.md`])}
          canSendEmpty={files.length > 0}
          attachments={files.length ? files.map((name) => (
            <AttachmentChip key={name} name={name} meta="12 KB" image={name.endsWith(".png")} onRemove={() => setFiles((list) => list.filter((file) => file !== name))} />
          )) : undefined}
        />
      </Board>
    </div>
  );
}
