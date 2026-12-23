/**
 * Transactional email templates. Table layout and inline styles only, because
 * most mail clients ignore flexbox and stylesheets. Job titles, company names
 * and failure reasons come from scraped pages, so every value is escaped.
 */

export interface RenderedEmail {
    subject: string;
    html: string;
    text: string;
}

export interface EmailContent {
    subject: string;
    heading: string;
    greetingName: string;
    paragraphs: string[];
    accent: string;
    rows?: Array<{ label: string; value: string }>;
    listTitle?: string;
    list?: string[];
    action?: { label: string; url: string };
    links?: Array<{ label: string; url: string }>;
}

export function escapeHtml(value: unknown): string {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** Only http(s) links are rendered; anything else is dropped. */
export function safeUrl(value?: string | null): string | null {
    if (!value) return null;
    try {
        const url = new URL(value);
        return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
    } catch {
        return null;
    }
}

/** Header values must stay on one line. */
function headerSafe(value: string): string {
    return value.replace(/[\r\n]+/g, " ").trim().slice(0, 250);
}

export function renderEmail(content: EmailContent): RenderedEmail {
    const actionUrl = safeUrl(content.action?.url);
    const links = (content.links ?? [])
        .map((link) => ({ label: link.label, url: safeUrl(link.url) }))
        .filter((link): link is { label: string; url: string } => Boolean(link.url));

    const rowsHtml = (content.rows ?? [])
        .map(
            (row) => `<tr>
<td style="padding:8px 0;border-bottom:1px solid #e5e7eb;color:#6b7280;font-size:13px;">${escapeHtml(row.label)}</td>
<td align="right" style="padding:8px 0;border-bottom:1px solid #e5e7eb;color:#111827;font-size:13px;font-weight:600;">${escapeHtml(row.value)}</td>
</tr>`,
        )
        .join("");

    const listHtml = content.list?.length
        ? `<p style="margin:20px 0 6px;font-size:13px;font-weight:700;color:#111827;">${escapeHtml(content.listTitle ?? "Details")}</p>
<ul style="margin:0;padding-left:20px;color:#374151;font-size:14px;line-height:1.6;">${content.list
              .map((item) => `<li>${escapeHtml(item)}</li>`)
              .join("")}</ul>`
        : "";

    const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(content.subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:8px;border-top:4px solid ${content.accent};">
<tr><td style="padding:28px;">
<p style="margin:0 0 16px;font-size:13px;font-weight:700;color:#6b7280;">JobPilot</p>
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.35;color:#111827;">${escapeHtml(content.heading)}</h1>
<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#374151;">Hi ${escapeHtml(content.greetingName)},</p>
${content.paragraphs.map((p) => `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#374151;">${escapeHtml(p)}</p>`).join("")}
${rowsHtml ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px;">${rowsHtml}</table>` : ""}
${listHtml}
${actionUrl ? `<p style="margin:28px 0 8px;"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;background:${content.accent};color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:6px;font-size:14px;font-weight:700;">${escapeHtml(content.action!.label)}</a></p>` : ""}
${links.map((link) => `<p style="margin:12px 0 0;font-size:13px;color:#6b7280;">${escapeHtml(link.label)}: <a href="${escapeHtml(link.url)}" style="color:#2563eb;word-break:break-all;">${escapeHtml(link.url)}</a></p>`).join("")}
</td></tr></table>
<p style="margin:16px 0 0;font-size:12px;color:#6b7280;">Sent by JobPilot about your job search.</p>
</td></tr></table>
</body>
</html>`;

    const text = [
        content.heading,
        "",
        `Hi ${content.greetingName},`,
        "",
        ...content.paragraphs,
        ...(content.rows?.length ? ["", ...content.rows.map((row) => `${row.label}: ${row.value}`)] : []),
        ...(content.list?.length
            ? ["", `${content.listTitle ?? "Details"}:`, ...content.list.map((item) => `- ${item}`)]
            : []),
        ...(actionUrl ? ["", `${content.action!.label}: ${actionUrl}`] : []),
        ...links.map((link) => `${link.label}: ${link.url}`),
    ].join("\n");

    return { subject: headerSafe(content.subject), html, text };
}
