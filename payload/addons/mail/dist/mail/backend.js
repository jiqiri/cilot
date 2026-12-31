import { sendSmtpMail, verifySmtp, } from "./smtp.js";
import { downloadParts as imapDownloadParts, listFolders as imapListFolders, readMessage as imapReadMessage, searchMessages as imapSearchMessages, } from "./imap.js";
import { downloadPop3Parts, listPop3Folders, readPop3Message, searchPop3Messages, } from "./pop3.js";
/** The configured protocol. Older profiles without the field keep using IMAP. */
export function mailProtocol(profile) {
    return profile.protocol === "pop3" ? "pop3" : "imap";
}
export async function listFoldersFor(secrets, profile) {
    return mailProtocol(profile) === "pop3"
        ? listPop3Folders(secrets)
        : imapListFolders(secrets);
}
export async function searchMessagesFor(secrets, profile, folder, query, since, limit) {
    return mailProtocol(profile) === "pop3"
        ? searchPop3Messages(secrets, folder, query, since, limit)
        : imapSearchMessages(secrets, folder, query, since, limit);
}
export async function readMessageFor(secrets, profile, folder, uid) {
    return mailProtocol(profile) === "pop3"
        ? readPop3Message(secrets, folder, uid, profile)
        : imapReadMessage(secrets, folder, uid, profile);
}
export async function downloadPartsFor(secrets, profile, folder, uid, parts, maxBytesPerPart) {
    return mailProtocol(profile) === "pop3"
        ? downloadPop3Parts(secrets, folder, uid, parts, maxBytesPerPart)
        : imapDownloadParts(secrets, folder, uid, parts, maxBytesPerPart);
}
export async function sendMailFor(accountId, secrets, profile, input, workspace) {
    return sendSmtpMail(accountId, secrets, profile, input, workspace);
}
export async function verifySmtpFor(secrets, profile) {
    await verifySmtp(secrets, profile);
}
