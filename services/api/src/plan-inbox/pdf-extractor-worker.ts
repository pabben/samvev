import { parentPort, workerData } from "node:worker_threads";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

if (!parentPort) throw new Error("Plan PDF extractor requires a parent port");
const MAX_PAGES = 80,
  MAX_TEXT = 200_000;
try {
  const data = new Uint8Array(workerData as Uint8Array);
  const document = await getDocument({
    data,
    isEvalSupported: false,
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  }).promise;
  if (document.numPages > MAX_PAGES) {
    parentPort.postMessage({ ok: false, code: "page_limit" });
  } else {
    const pages: string[] = [];
    let length = 0;
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber),
        content = await page.getTextContent();
      const rows = new Map<
        number,
        Array<{ x: number; text: string; eol: boolean }>
      >();
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        const y = Math.round(item.transform[5] ?? 0),
          x = item.transform[4] ?? 0,
          list = rows.get(y) ?? [];
        list.push({
          x,
          text: item.str.replace(/[\t ]+/g, " ").trim(),
          eol: item.hasEOL,
        });
        rows.set(y, list);
      }
      const text = [...rows.entries()]
        .sort((a, b) => b[0] - a[0])
        .map(([, items]) =>
          items
            .sort((a, b) => a.x - b.x)
            .map((item) => item.text + (item.eol ? "\n" : ""))
            .join(" ")
            .replace(/[ \t]+\n/g, "\n")
            .replace(/[ \t]+/g, " ")
            .trim(),
        )
        .filter(Boolean)
        .join("\n");
      length += text.length + 1;
      if (length > MAX_TEXT)
        throw Object.assign(new Error("text_limit"), {
          planCode: "text_limit",
        });
      pages.push(text);
    }
    parentPort.postMessage({ ok: true, text: pages.join("\n") });
  }
} catch (error) {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  const code =
    (error as { planCode?: string })?.planCode ??
    (message.includes("password") ? "encrypted_pdf" : "extract_failed");
  parentPort.postMessage({ ok: false, code });
}
