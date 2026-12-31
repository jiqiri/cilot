import type { Profile } from "../shared/profile.js";
import {
  sendSmtpMail,
  verifySmtp,
  type OutgoingMailInput,
  type SendResult,
} from "./smtp.js";
import type { Secrets } from "../shared/secrets.js";
import {
  downloadParts as imapDownloadParts,
  listFolders as imapListFolders,
  readMessage as imapReadMessage,
  searchMessages as imapSearchMessages,
} from "./imap.js";
import {
  downloadPop3Parts,
  listPop3Folders,
  readPop3Message,
  searchPop3Messages,
} from "./pop3.js";
import type {
  AttachmentInfo,
  DownloadedPart,
  FolderInfo,
  MessageDetail,
  MessageSummary,
} from "./types.js";

export type MailProtocol = "imap" | "pop3";

/** The configured protocol. Older profiles without the field keep using IMAP. */
export function mailProtocol(profile: Profile): MailProtocol {
  return profile.protocol === "pop3" ? "pop3" : "imap";
}

export async function listFoldersFor(
  secrets: Secrets,
  profile: Profile,
): Promise<FolderInfo[]> {
  return mailProtocol(profile) === "pop3"
    ? listPop3Folders(secrets)
    : imapListFolders(secrets);
}

export async function searchMessagesFor(
  secrets: Secrets,
  profile: Profile,
  folder: string,
  query: string | undefined,
  since: Date,
  limit: number,
): Promise<MessageSummary[]> {
  return mailProtocol(profile) === "pop3"
    ? searchPop3Messages(secrets, folder, query, since, limit)
    : imapSearchMessages(secrets, folder, query, since, limit);
}

export async function readMessageFor(
  secrets: Secrets,
  profile: Profile,
  folder: string,
  uid: number,
): Promise<MessageDetail> {
  return mailProtocol(profile) === "pop3"
    ? readPop3Message(secrets, folder, uid, profile)
    : imapReadMessage(secrets, folder, uid, profile);
}

export async function downloadPartsFor(
  secrets: Secrets,
  profile: Profile,
  folder: string,
  uid: number,
  parts: AttachmentInfo[],
  maxBytesPerPart: number,
): Promise<DownloadedPart[]> {
  return mailProtocol(profile) === "pop3"
    ? downloadPop3Parts(secrets, folder, uid, parts, maxBytesPerPart)
    : imapDownloadParts(secrets, folder, uid, parts, maxBytesPerPart);
}

export async function sendMailFor(
  accountId: string,
  secrets: Secrets,
  profile: Profile,
  input: OutgoingMailInput,
  workspace: string,
): Promise<SendResult> {
  return sendSmtpMail(accountId, secrets, profile, input, workspace);
}

export async function verifySmtpFor(secrets: Secrets, profile: Profile): Promise<void> {
  await verifySmtp(secrets, profile);
}
