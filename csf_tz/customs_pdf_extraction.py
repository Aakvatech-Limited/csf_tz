"""Extract normalized TRA PDF text coordinates on the server."""

from io import BytesIO

import frappe
import pdfplumber


@frappe.whitelist(methods=["POST"])
def extract_pdf(file_name):
	if not frappe.has_permission("TRA Customs Assessment", ptype="create"):
		frappe.throw("Assessment creation permission required.", frappe.PermissionError)
	file = frappe.get_doc("File", file_name)
	file.check_permission("read")
	if not file.is_private or file.is_remote_file:
		frappe.throw("Select a private local PDF.")
	content = file.get_content()
	if not isinstance(content, bytes) or len(content) > 20 * 1024 * 1024 or not content.startswith(b"%PDF-"):
		frappe.throw("Invalid PDF or file exceeds 20 MB.")
	pages = []
	count = 0
	with pdfplumber.open(BytesIO(content)) as pdf:
		if not pdf.pages or len(pdf.pages) > 100:
			frappe.throw("PDF must contain between 1 and 100 pages.")
		for page in pdf.pages:
			if page.width <= 0 or page.height <= 0 or abs(page.width / page.height - 595 / 842) > 0.1:
				frappe.throw("Unsupported TRA page format.")
			words = page.extract_words(x_tolerance=1, y_tolerance=2)
			count += len(words)
			if count > 200000:
				frappe.throw("PDF text exceeds extraction limit.")
			pages.append(
				[
					{"x": w["x0"] * 595 / page.width, "y": w["bottom"] * 842 / page.height, "s": w["text"]}
					for w in words
				]
			)
	return pages
