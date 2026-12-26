import { writeFile } from "node:fs/promises";

// A self-contained synthetic PDF: no user-library files are read or copied.
export async function makeFixture(path) {
  const paragraphs = [
    "Background. Rock deformation depends on temperature and stress. Existing models cannot explain all observations. This study addresses that gap.",
    "The rock is strong, but the rock fractures under loading. We account for temperature and account for pressure. Fig. 2 illustrates the result. Smith et al. report similar findings.",
    "Methods. We load each sample at a constant rate. The response is measured during loading. Data are recorded at regular intervals. Each experiment is repeated three times.",
    "Results. The first sample deforms slowly. The second sample fractures suddenly. Increasing temperature changes the response. These observations support our hypothesis.",
    "Discussion. Our model explains the observed transition. However, the experiments cover only a limited range. Further work should examine different materials. The findings provide a basis for future studies."
  ];
  const lines = ["Zotero EchoRead - isolated native test", ""];
  for (const paragraph of paragraphs) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      if ((line + word).length > 82) { lines.push(line); line = ""; }
      line += (line ? " " : "") + word;
    }
    lines.push(line, "");
  }
  const stream = `BT /F1 11 Tf 14 TL 48 752 Td\n${lines.map((line, i) => `${i ? "T* " : ""}(${line.replace(/[\\()]/g, "\\$&")}) Tj`).join("\n")}\nET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`
  ];
  await writeObjects(path, objects);
}

export async function makeLayoutFixture(path) {
  const draw = (x, y, lines) => `BT /F1 11 Tf 14 TL ${x} ${y} Td\n${lines.map((line, i) => `${i ? "T* " : ""}(${line.replace(/[\\()]/g, "\\$&")}) Tj`).join("\n")}\nET`;
  const left = [
    "Temperature changes the measured response.",
    "The leftcolumnmarker identifies this sample.",
    "Existing models describe loading behavior.",
    "However, further measurements are needed.",
    "The material contains micro-", "scopic features that influence deformation."
  ];
  const right = [
    "Pressure also changes the measured response.",
    "The rightcolumnmarker identifies that sample.",
    "Independent observations support the model.",
    "The experimental conditions remain controlled.",
    "These results motivate additional studies.", "The evidence is consistent with our hypothesis."
  ];
  const streams = [
    draw(48, 730, left) + "\n" + draw(324, 730, right) + "\n" + draw(48, 76, [
      "The crosspageboundarymarker connects the previous evidence to the next page and",
      "establishes a continuous argument about the measured response under loading"
    ]),
    draw(48, 748, [
      "with independent evidence from a second experiment. This completes the argument.",
      "The continuation remains part of the same scientific discussion.", "", "Conclusion. Further data are needed to test the model."
    ])
  ];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  ];
  streams.forEach((stream, i) => {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  });
  await writeObjects(path, objects);
}

async function writeObjects(path, objects) {
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const start = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  pdf += offsets.slice(1).map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  await writeFile(path, pdf);
}
