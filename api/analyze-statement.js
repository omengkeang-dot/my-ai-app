// Vercel function: bank statement fraud check that works like Claude.ai.
// Claude gets the real PDF file plus a Python sandbox (code execution),
// so it can recompute every balance and inspect the PDF's edit history.
//
// The page sends: { fileBase64, fileName, question }
// Needs ANTHROPIC_API_KEY in Vercel. Set maxDuration to 300 in vercel.json.

const API = "https://api.anthropic.com/v1";
const MODEL = "claude-sonnet-5-5"; // or "claude-opus-5-5" for the deepest checks
const FILES_BETA = "files-api-2025-04-14";

const SYSTEM_PROMPT = `You are a senior bank credit officer and document fraud examiner.
You review customer bank statements (PDF) for signs of tampering or fraud.

Always use the code execution tool. Never estimate numbers by eye.
Work in this order:
1. Extract every transaction (date, description, money in, money out, balance) with Python.
2. Recompute the running balance row by row. List every row where
   previous balance + money in - money out does not equal the printed balance.
3. Check that money in / money out totals match the summary totals.
4. Compare amounts in the description text against the amount columns.
5. Inspect the PDF itself: metadata (Producer, Creator, CreationDate, ModDate),
   number of incremental saves (count of %%EOF), annotations, highlights, comments,
   and fonts that differ from the rest of the document.
6. Look for behaviour red flags: round-number deposits, money that comes in and
   leaves quickly (pass-through), salary that doesn't match the stated employer,
   gaps in dates, and transactions on bank holidays.

Report format (keep it short and clear):
- Verdict: Low / Medium / High risk, in one sentence.
- Math errors: each with date, page, expected vs printed balance.
- File edit history: what the metadata shows.
- Other red flags.
- What this cannot prove, and what to verify with the issuing bank.
Never say a statement is definitely fake or definitely genuine.
Recommend verifying with the issuing bank when you find any math error.`;

const headers = (extra = {}) => ({
  "x-api-key": process.env.ANTHROPIC_API_KEY,
  "anthropic-version": "2023-06-01",
  "anthropic-beta": FILES_BETA,
  ...extra,
});

async function uploadFile(base64, name) {
  const form = new FormData();
  const bytes = Buffer.from(base64, "base64");
  form.append("file", new Blob([bytes], { type: "application/pdf" }), name || "statement.pdf");
  const r = await fetch(`${API}/files`, { method: "POST", headers: headers(), body: form });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error?.message || "File upload failed");
  return data.id;
}

async function deleteFile(id) {
  try { await fetch(`${API}/files/${id}`, { method: "DELETE", headers: headers() }); } catch {}
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: "ANTHROPIC_API_KEY is not set" });

  const { fileBase64, fileName, question } = req.body || {};
  if (!fileBase64) return res.status(400).json({ error: "No PDF received" });

  let fileId;
  try {
    fileId = await uploadFile(fileBase64, fileName);

    const messages = [{
      role: "user",
      content: [
        { type: "container_upload", file_id: fileId },
        { type: "text", text: question || "Check this bank statement for signs of fraud or tampering." },
      ],
    }];

    let containerId;
    let finalText = "";

    // Long jobs pause or hit the length limit; keep going up to 6 rounds.
    for (let round = 0; round < 6; round++) {
      const body = {
        model: MODEL,
        max_tokens: 16000,
        system: SYSTEM_PROMPT,
        messages,
        tools: [{ type: "code_execution_20260521", name: "code_execution" }],
      };
      if (containerId) body.container = containerId;

      const r = await fetch(`${API}/messages`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error?.message || "API error");

      containerId = data.container?.id || containerId;
      finalText += (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");

      if (data.stop_reason === "pause_turn") {
        messages.push({ role: "assistant", content: data.content });
        continue;
      }
      if (data.stop_reason === "max_tokens") {
        messages.push({ role: "assistant", content: data.content });
        messages.push({ role: "user", content: "Continue exactly where you stopped." });
        continue;
      }
      break; // finished normally
    }

    return res.status(200).json({ reply: finalText.trim() || "No answer was produced. Please try again." });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  } finally {
    if (fileId) await deleteFile(fileId); // don't keep customer documents stored
  }
};
