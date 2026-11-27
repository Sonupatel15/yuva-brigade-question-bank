# ADR-0008: Documents built in the browser (Status: accepted)
The API returns a render model (answers stripped server-side for question papers). The browser builds DOCX (`docx`), PDF (print-styled page + Save as PDF),
ZIP (JSZip) and Excel reports (small in-repo XLSX writer). Excel import is parsed in the browser (in-repo XLSX reader on JSZip) and sent in 100-row chunks.
