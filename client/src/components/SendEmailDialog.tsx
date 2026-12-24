import { AlertTriangle, AtSign, Clock3, FileText, Mail, Send } from "lucide-react";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { Glyph } from "./Glyph.js";

/**
 * Final review step shown before any email leaves ApplyEmail. It repeats the
 * recipient, subject, message, sender and attachment/follow-up details so a
 * generated draft can never be sent by accident.
 */
export function SendEmailDialog({
  open,
  title,
  description,
  recipients,
  subject,
  body,
  senderEmail,
  resumeFileName,
  resumeAttached = true,
  followUpNote,
  note,
  confirmLabel = "Send email",
  cancelLabel = "Keep reviewing",
  busyLabel = "Sending…",
  busy = false,
  onConfirm,
  onCancel
}: {
  open: boolean;
  title: string;
  description?: string;
  recipients: string[];
  subject: string;
  body?: string;
  senderEmail?: string | null;
  resumeFileName?: string | null;
  resumeAttached?: boolean;
  followUpNote?: string | null;
  note?: string | null;
  confirmLabel?: string;
  cancelLabel?: string;
  busyLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const recipientsList = recipients.map((value) => value.trim()).filter(Boolean);
  const previewText = body?.trim() ?? "";
  const attachmentLabel = resumeFileName
    ? resumeFileName
    : resumeAttached
      ? "Resume attached"
      : "No resume attached";

  return (
    <ConfirmDialog
      open={open}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      busyLabel={busyLabel}
      busy={busy}
      icon={Send}
      panelClassName="max-w-[540px]"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <div className="send-confirm">
        <dl className="send-confirm-meta">
          <div className="send-confirm-row">
            <dt><Glyph icon={Mail} size={13} /> To</dt>
            <dd>
              {recipientsList.length <= 1 ? (
                <span className="break-all">{recipientsList[0] ?? "—"}</span>
              ) : (
                <span className="send-confirm-chips">
                  {recipientsList.map((recipient) => (
                    <span key={recipient} className="send-confirm-chip">{recipient}</span>
                  ))}
                </span>
              )}
            </dd>
          </div>
          <div className="send-confirm-row">
            <dt><Glyph icon={FileText} size={13} /> Subject</dt>
            <dd className="font-semibold text-neutral-900">{subject.trim() || "—"}</dd>
          </div>
          {senderEmail && (
            <div className="send-confirm-row">
              <dt><Glyph icon={AtSign} size={13} /> From</dt>
              <dd className="break-all">{senderEmail}</dd>
            </div>
          )}
          <div className="send-confirm-row">
            <dt><Glyph icon={FileText} size={13} /> Attach</dt>
            <dd className="break-all">{attachmentLabel}</dd>
          </div>
          {followUpNote && (
            <div className="send-confirm-row">
              <dt><Glyph icon={Clock3} size={13} /> Follow-up</dt>
              <dd>{followUpNote}</dd>
            </div>
          )}
        </dl>

        {previewText && (
          <div className="send-confirm-preview">
            <p className="send-confirm-preview-label">Message preview</p>
            <p className="send-confirm-preview-body">{previewText}</p>
          </div>
        )}

        {note && <p className="send-confirm-note">{note}</p>}
        <p className="send-confirm-warning">
          <Glyph icon={AlertTriangle} size={14} />
          <span>This sends immediately from your connected Gmail and can&apos;t be undone.</span>
        </p>
      </div>
    </ConfirmDialog>
  );
}
