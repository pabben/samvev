import { Worker } from "node:worker_threads";

export type PdfExtraction =
  | { ok: true; text: string }
  | {
      ok: false;
      code:
        | "encrypted_pdf"
        | "page_limit"
        | "text_limit"
        | "timeout"
        | "extract_failed";
    };
const TIMEOUT_MS = 15_000,
  HEAP_MB = 192;
export async function extractPlanPdf(pdf: Buffer): Promise<PdfExtraction> {
  return new Promise((resolve) => {
    let settled = false,
      result: PdfExtraction | undefined;
    const worker = new Worker(
      new URL("./pdf-extractor-bootstrap.mjs", import.meta.url),
      {
        workerData: new Uint8Array(pdf),
        resourceLimits: {
          maxOldGenerationSizeMb: HEAP_MB,
          maxYoungGenerationSizeMb: 24,
        },
        stdout: true,
        stderr: true,
      },
    );
    worker.stdout?.resume();
    worker.stderr?.resume();
    const finish = (value: PdfExtraction) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      void worker.terminate();
      finish({ ok: false, code: "timeout" });
    }, TIMEOUT_MS);
    worker.once("message", (message: PdfExtraction) => {
      result = message;
    });
    worker.once("error", () => finish({ ok: false, code: "extract_failed" }));
    worker.once("exit", (code) =>
      finish(
        code === 0 && result ? result : { ok: false, code: "extract_failed" },
      ),
    );
  });
}
