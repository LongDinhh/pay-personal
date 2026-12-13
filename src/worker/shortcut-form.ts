// The original bytes have already been bounded and authenticated by the caller.
// Let the runtime handle multipart boundaries and UTF-8 (including literal '+').
export async function parseShortcutForm(raw: string, contentType: string) {
  try {
    const form = await new Response(raw, { headers: { 'Content-Type': contentType } }).formData();
    const fields: { title?: string; message?: string } = {};
    for (const [key, value] of form.entries()) {
      if ((key !== 'title' && key !== 'message') || typeof value !== 'string' || key in fields) {
        return null;
      }
      fields[key] = value;
    }
    return fields.message?.trim() ? fields : null;
  } catch {
    return null;
  }
}
