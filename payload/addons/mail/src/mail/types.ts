/**
 * Shapes shared by the IMAP and POP3 backends.
 *
 * Both protocols feed the same four tools. IMAP has folders and per-message flags; POP3 has
 * one maildrop (`INBOX`), no flags and no server-side search, so its backend maps everything
 * onto the same shapes and documents the differences in the returned text.
 */

export interface FolderInfo {
  path: string;
  name: string;
  delimiter: string;
  specialUse?: string;
  messages?: number;
  unseen?: number;
}

export interface MessageSummary {
  uid: number;
  messageId: string;
  folder: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  snippet: string;
  labels: string[];
  unread: boolean;
  size: number;
}

export interface AttachmentInfo {
  part: string;
  filename: string;
  mime: string;
  size: number;
  inline: boolean;
}

export interface MessageDetail extends MessageSummary {
  cc: string;
  text: string;
  bodyTruncated: boolean;
  attachments: AttachmentInfo[];
}

export interface DownloadedPart {
  info: AttachmentInfo;
  buffer: Buffer;
  /** True when the server had more bytes than the limit allowed. */
  truncated: boolean;
}
