"""Company-specific tax account defaults; never overwrite a confirmed default implicitly."""

import frappe

DEFAULT_DOCTYPE = "Customs Tax Account Default"


def get_defaults(company):
	if not company:
		return {}
	return {
		row.tax_type: row
		for row in frappe.get_list(
			DEFAULT_DOCTYPE,
			filters={"company": company},
			fields=["tax_type", "account_head", "accounting_treatment"],
			limit_page_length=0,
		)
	}


def apply_defaults(doc):
	if not doc.company or not frappe.has_permission(DEFAULT_DOCTYPE, ptype="read"):
		return
	defaults = get_defaults(doc.company)
	for row in doc.item_taxes:
		if row.account_head or row.tax_type not in defaults:
			continue
		default = defaults[row.tax_type]
		account = frappe.get_doc("Account", default.account_head)
		account.check_permission("read")
		if account.company != doc.company or account.is_group or account.disabled:
			frappe.throw("The customs tax default references an invalid company account.")
		row.account_head = default.account_head
		if not row.accounting_treatment or row.accounting_treatment == "Review":
			row.accounting_treatment = default.accounting_treatment


def remember_defaults(doc):
	# Only users with master creation rights may establish a new default.
	if not frappe.has_permission(DEFAULT_DOCTYPE, ptype="create"):
		frappe.throw("Permission to create Customs Tax Account Default is required.", frappe.PermissionError)
	choices = {}
	for row in doc.item_taxes:
		if not row.account_head or row.accounting_treatment not in (
			"Capitalizable",
			"Recoverable",
			"Expense",
			"Review",
		):
			continue
		choice = (row.account_head, row.accounting_treatment)
		if row.tax_type in choices and choices[row.tax_type] != choice:
			frappe.throw(
				"Conflicting defaults for the same customs tax type. Save without remembering defaults."
			)
		choices[row.tax_type] = choice
	# Serialize first-time default establishment within each company.
	frappe.db.get_value("Company", doc.company, "name", for_update=True)
	for tax_type, (account, treatment) in choices.items():
		existing = frappe.db.get_value(
			DEFAULT_DOCTYPE, {"company": doc.company, "tax_type": tax_type}, "name"
		)
		if existing:
			default = frappe.get_doc(DEFAULT_DOCTYPE, existing)
			default.check_permission("read")
			if (default.account_head, default.accounting_treatment) != (account, treatment):
				frappe.throw(
					"A different company tax default exists. Edit the default master explicitly or save without remembering."
				)
			continue
		frappe.get_doc(
			{
				"doctype": DEFAULT_DOCTYPE,
				"company": doc.company,
				"tax_type": tax_type,
				"account_head": account,
				"accounting_treatment": treatment,
			}
		).insert()
