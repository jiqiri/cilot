/** Text helpers shared by the IMAP and POP3 readers. */
export function stripHtml(value) {
    return value
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/\s+/g, " ")
        .trim();
}
export function snippetOf(value) {
    const collapsed = value.replace(/\s+/g, " ").trim();
    return collapsed.length > 240 ? `${collapsed.slice(0, 239)}…` : collapsed;
}
