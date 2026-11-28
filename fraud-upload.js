// fraud-upload.js
// Add to your page with: <script src="/fraud-upload.js"></script>
// It gives you two functions you can call from your existing chat code:
//   pickedFile()                      -> the PDF the user attached (or null)
//   analyzeStatement(file, question)  -> sends it to /api/analyze-statement and returns the reply text

const MAX_PDF_MB = 3; // Vercel's request limit is about 4.5 MB; base64 adds ~33%

let attachedFile = null;

// 1. Connect your paperclip button to a hidden file input
document.addEventListener("DOMContentLoaded", () => {
  const input = document.getElementById("pdf-input");     // <input type="file" id="pdf-input" ...>
  const button = document.getElementById("attach-btn");   // your paperclip button
  const chip = document.getElementById("file-chip");      // where the file name shows

  if (!input || !button) return;

  button.addEventListener("click", () => input.click());

  input.addEventListener("change", () => {
    const file = input.files[0];
    input.value = ""; // lets the same file be picked again later
    if (!file) return;

    if (file.type !== "application/pdf") {
      alert("Please attach a PDF file.");
      return;
    }
    if (file.size > MAX_PDF_MB * 1024 * 1024) {
      alert(`This PDF is larger than ${MAX_PDF_MB} MB. Please use a smaller file.`);
      return;
    }

    attachedFile = file;
    if (chip) {
      chip.textContent = "📄 " + file.name + "  ✕";
      chip.hidden = false;
      chip.onclick = () => { attachedFile = null; chip.hidden = true; };
    }
  });
});

// 2. Returns the attached PDF, then clears it so it isn't sent twice
function pickedFile() {
  const file = attachedFile;
  attachedFile = null;
  const chip = document.getElementById("file-chip");
  if (chip) chip.hidden = true;
  return file;
}

// 3. Turns the PDF into text the server can receive (base64)
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () => reject(new Error("Could not read the file"));
    reader.readAsDataURL(file);
  });
}

// 4. Sends the PDF to the fraud-check function and waits for the answer
async function analyzeStatement(file, question) {
  const fileBase64 = await fileToBase64(file);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 310000); // a bit over the 300 s server limit

  try {
    const res = await fetch("/api/analyze-statement", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileBase64, fileName: file.name, question }),
      signal: controller.signal,
    });

    // If Vercel itself rejects the request, the reply may not be JSON
    const raw = await res.text();
    let data;
    try { data = JSON.parse(raw); } catch { throw new Error(res.status === 413 ? "The file is too large." : "The server didn't respond correctly."); }

    if (!res.ok) throw new Error(data.error || "The check failed.");
    return data.reply;
  } catch (err) {
    if (err.name === "AbortError") throw new Error("The check took too long. Try a shorter statement.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
