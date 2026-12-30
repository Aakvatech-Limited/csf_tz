import frappe
from frappe.model.document import Document

from csf_tz.customs_tax_defaults import apply_defaults


class TRACustomsAssessment(Document):
	def before_validate(self):
		doc = self
		apply_defaults(doc)
		has_declared = False
		has_assessed = False
		for valuation in doc.valuations:
			if valuation.valuation_state == "Declared":
				has_declared = True
			elif valuation.valuation_state == "Assessed":
				has_assessed = True
		doc.assessment_stage = "Awaiting Declaration"
		if has_assessed:
			doc.assessment_stage = "Assessed"
		elif has_declared or doc.declaration_document:
			doc.assessment_stage = "Declared"
		items = {}
		warnings = []
		totals = {"IMP": 0, "CPF": 0, "RDL": 0, "VAT": 0}
		doc.total_declared_taxes = 0
		doc.total_assessed_taxes = 0
		doc.total_relief = 0
		doc.total_recoverable_taxes = 0
		doc.total_capitalizable_taxes = 0
		doc.total_other_taxes = 0
		doc.total_declared_customs_value = 0
		doc.total_assessed_customs_value = 0
		for row in doc.customs_items:
			if frappe.utils.cint(row.customs_item_number) <= 0 or row.customs_item_number in items:
				frappe.throw("Customs item numbers must be positive and unique.")
			items[row.customs_item_number] = row
			row.total_import_duty = 0
			row.total_cpf = 0
			row.total_rdl = 0
			row.total_vat = 0
			row.total_other_taxes = 0
			row.total_taxes = 0
			row.customs_value_difference = 0
			if has_assessed and has_declared:
				row.customs_value_difference = frappe.utils.flt(
					row.assessed_customs_value
				) - frappe.utils.flt(row.declared_customs_value)
			doc.total_declared_customs_value = doc.total_declared_customs_value + frappe.utils.flt(
				row.declared_customs_value
			)
			doc.total_assessed_customs_value = doc.total_assessed_customs_value + frappe.utils.flt(
				row.assessed_customs_value
			)
		doc.customs_valuation_difference = 0
		if has_assessed and has_declared:
			doc.customs_valuation_difference = (
				doc.total_assessed_customs_value - doc.total_declared_customs_value
			)
		component_keys = []
		invoice_total = 0
		for row in doc.item_components:
			if row.customs_item_number not in items:
				frappe.throw("Component refers to an unknown customs item.")
			key = (row.customs_item_number, row.component_number)
			if frappe.utils.cint(row.component_number) <= 0 or key in component_keys:
				frappe.throw("Component numbers must be positive and unique within each item.")
			component_keys.append(key)
			invoice_total = invoice_total + frappe.utils.flt(row.declared_invoice_price)
		for row in doc.item_taxes:
			if row.customs_item_number not in items:
				frappe.throw("Tax refers to an unknown customs item.")
			declared_amount = frappe.utils.flt(row.declared_tax_amount)
			declared_relief = frappe.utils.flt(row.declared_relief_amount)
			if declared_amount < 0 or declared_relief < 0:
				frappe.throw("Declared tax and relief amounts cannot be negative.")
			if row.declared_tax_captured:
				doc.total_declared_taxes = doc.total_declared_taxes + declared_amount
			amount = 0
			relief = 0
			if has_assessed:
				amount = frappe.utils.flt(row.assessed_amount)
				relief = frappe.utils.flt(row.relief_amount)
			if amount < 0 or relief < 0:
				frappe.throw("Tax and relief amounts cannot be negative.")
			recoverable = frappe.utils.flt(row.recoverable_amount)
			capitalizable = frappe.utils.flt(row.capitalizable_amount)
			if row.accounting_treatment == "Recoverable":
				recoverable = amount
				capitalizable = 0
			elif row.accounting_treatment == "Capitalizable":
				recoverable = 0
				capitalizable = amount
			elif row.accounting_treatment != "Partially Recoverable":
				recoverable = 0
				capitalizable = 0
			if recoverable < 0 or capitalizable < 0 or recoverable + capitalizable > amount + 0.01:
				frappe.throw("Tax allocation exceeds the assessed amount.")
			row.recoverable_amount = recoverable
			row.capitalizable_amount = capitalizable
			doc.total_recoverable_taxes = doc.total_recoverable_taxes + recoverable
			doc.total_capitalizable_taxes = doc.total_capitalizable_taxes + capitalizable
			doc.total_assessed_taxes = doc.total_assessed_taxes + amount
			doc.total_relief = doc.total_relief + relief
			item = items[row.customs_item_number]
			item.total_taxes = item.total_taxes + amount
			if row.tax_type in totals:
				totals[row.tax_type] = totals[row.tax_type] + amount
			else:
				doc.total_other_taxes = doc.total_other_taxes + amount
			if row.tax_type == "IMP":
				item.total_import_duty = item.total_import_duty + amount
			elif row.tax_type == "CPF":
				item.total_cpf = item.total_cpf + amount
			elif row.tax_type == "RDL":
				item.total_rdl = item.total_rdl + amount
			elif row.tax_type == "VAT":
				item.total_vat = item.total_vat + amount
			else:
				item.total_other_taxes = item.total_other_taxes + amount
		doc.total_import_duty = totals["IMP"]
		doc.total_cpf = totals["CPF"]
		doc.total_rdl = totals["RDL"]
		doc.total_import_vat = totals["VAT"]
		states = []
		for row in doc.valuations:
			if row.valuation_state in states:
				frappe.throw("Duplicate valuation state.")
			states.append(row.valuation_state)
			if row.currency != doc.assessment_currency:
				frappe.throw("Valuation currency must match assessment currency.")
			if (
				row.valuation_state == "Assessed"
				and abs(frappe.utils.flt(row.total_customs_value) - doc.total_assessed_customs_value) > 0.005
			):
				warnings.append("Assessed header and item customs values differ.")
		if frappe.utils.cint(doc.number_of_items) > 0 and frappe.utils.cint(doc.number_of_items) != len(
			doc.customs_items
		):
			warnings.append("Declared item count differs from captured items.")
		if (
			has_declared
			and doc.item_components
			and abs(invoice_total - frappe.utils.flt(doc.total_invoice_value)) > 0.01
		):
			warnings.append("Declared component invoice prices differ from invoice total.")
		if has_declared and not has_assessed:
			doc.total_assessed_customs_value = 0
		if has_assessed and not doc.customs_items:
			warnings.append("Assessed valuation exists but no customs items have been captured.")
		for row in doc.related_transactions:
			if row.reference_doctype not in [
				"Purchase Invoice",
				"Purchase Receipt",
				"Foreign Import Transaction",
				"Landed Cost Voucher",
				"Payment Entry",
				"Journal Entry",
			]:
				frappe.throw("Unsupported reference document type.")
		doc.verification_warnings = "\n".join(warnings)
