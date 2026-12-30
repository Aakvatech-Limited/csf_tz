from hashlib import sha256

import frappe
from frappe.model.document import Document


class CustomsTaxAccountDefault(Document):
	def validate(self):
		account = frappe.get_doc("Account", self.account_head)
		account.check_permission("read")
		if account.company != self.company or account.is_group or account.disabled:
			frappe.throw("Select an enabled ledger account belonging to the company.")
		if frappe.db.exists(
			self.doctype, {"company": self.company, "tax_type": self.tax_type, "name": ["!=", self.name]}
		):
			frappe.throw("A default already exists for this company and tax type.")

	def autoname(self):
		# Stable unique name enforces one record per company and tax type.
		self.name = sha256(f"{self.company}\0{self.tax_type}".encode()).hexdigest()[:32]
