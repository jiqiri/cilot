/**
 * Shapes shared by the IMAP and POP3 backends.
 *
 * Both protocols feed the same four tools. IMAP has folders and per-message flags; POP3 has
 * one maildrop (`INBOX`), no flags and no server-side search, so its backend maps everything
 * onto the same shapes and documents the differences in the returned text.
 */
export {};
