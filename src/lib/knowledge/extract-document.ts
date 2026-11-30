import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import mammoth from "mammoth";

export const SUPPORTED_DOCUMENT_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
  "text/markdown",
] as const;

export type SupportedDocumentType =
  (typeof SUPPORTED_DOCUMENT_TYPES)[number];

const MAX_DOCUMENT_SIZE = 10 * 1024 * 1024;

/**
 * Extract readable text from PDF, DOCX, TXT and Markdown files.
 * The input is limited to 10 MB to protect server resources.
 */
export async function extractDocumentText(
  fileBytes: Uint8Array,
  mimeType: string,
): Promise<string> {
  if (!fileBytes || fileBytes.byteLength === 0) {
    throw new Error("The uploaded document is empty.");
  }

  if (fileBytes.byteLength > MAX_DOCUMENT_SIZE) {
    throw new Error("The document exceeds the 10 MB size limit.");
  }

  if (
    !SUPPORTED_DOCUMENT_TYPES.includes(
      mimeType as SupportedDocumentType,
    )
  ) {
    throw new Error("This document format is not supported.");
  }

  let extractedText = "";

  switch (mimeType) {
    case "application/pdf": {
      const loadingTask = getDocument({
        data: new Uint8Array(fileBytes),
      });
      const pdf = await loadingTask.promise;

      try {
        const pages: string[] = [];

        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
          const page = await pdf.getPage(pageNumber);
          const content = await page.getTextContent();

          const pageText = content.items
            .filter((item) => "str" in item)
            .map((item) => ("str" in item ? item.str : ""))
            .join(" ");

          pages.push(pageText);
        }

        extractedText = pages.join("\n\n");
      } finally {
        await loadingTask.destroy();
      }

      break;
    }

    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
      const result = await mammoth.extractRawText({
        buffer: Buffer.from(fileBytes),
      });

      extractedText = result.value;
      break;
    }

    case "text/plain":
    case "text/markdown": {
      extractedText = new TextDecoder("utf-8", {
        fatal: true,
      }).decode(fileBytes);

      break;
    }
  }

  const normalizedText = extractedText
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!normalizedText) {
    throw new Error(
      "No readable text was found. The document may be empty, scanned, or image-based.",
    );
  }

  return normalizedText;
}
