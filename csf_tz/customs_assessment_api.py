import frappe

from csf_tz.customs_landed_cost_allocation import allocate_by_item
from csf_tz.customs_tax_defaults import remember_defaults


@frappe.whitelist(methods=["POST"])
def tra_find_supplier_item_alias(supplier=None, product_name=None):
	supplier = supplier
	product = product_name
	matches = []
	if supplier and product:
		rows = frappe.get_list(
			"Item",
			filters={
				"disabled": 0,
				"supplier_items.supplier": supplier,
				"supplier_items.custom_tra_assessment_name": product,
			},
			fields=["name"],
			distinct=True,
			limit_page_length=3,
		)
		for row in rows:
			if row.name not in matches:
				matches.append(row.name)
	return {"item_code": matches[0] if len(matches) == 1 else "", "ambiguous": len(matches) > 1}


@frappe.whitelist(methods=["POST"])
def tra_save_master_links(payload=None):
	payload = frappe.parse_json(payload or "{}")
	doc = frappe.get_doc("TRA Customs Assessment", payload.get("name"))
	doc.check_permission("write")
	if doc.docstatus != 0 or str(doc.modified) != str(payload.get("modified")):
		frappe.throw("Assessment changed or is no longer a draft. Reload it.")
	parent_fields = {
		"supplier": "Supplier",
		"clearing_agent": "Supplier",
		"company": "Company",
		"country_of_last_consignment": "Country",
		"trading_country": "Country",
		"country_of_export": "Country",
		"country_of_destination": "Country",
		"delivery_term": "Incoterm",
		"weight_uom": "UOM",
		"invoice_currency": "Currency",
		"assessment_currency": "Currency",
		"freight_currency": "Currency",
		"insurance_currency": "Currency",
		"other_charges_currency": "Currency",
		"deductions_currency": "Currency",
	}
	child_fields = {
		"customs_items": {"customs_tariff_number": "Customs Tariff Number"},
		"item_components": {"item_code": "Item", "uom": "UOM"},
		"item_taxes": {"tax_type": "Customs Tax Type", "account_head": "Account"},
	}
	links = payload.get("links") or []
	for entry in payload.get("create_items") or []:
		component = None
		for row in doc.item_components:
			if row.name == entry.get("row"):
				component = row
		if not component:
			frappe.throw("Invalid component for new Item.")
		if component.item_code:
			frappe.throw("Component already has an Item.")
		item_code = (entry.get("item_code") or "").strip()
		item_group = entry.get("item_group")
		uom = entry.get("uom")
		if not item_code or not item_group or not uom:
			frappe.throw("Item Code, Item Group and UOM are required for auto-create.")
		if frappe.db.exists("Item", item_code):
			frappe.throw("Item already exists: " + item_code + ". Select it instead.")
		item = frappe.new_doc("Item")
		item.item_code = item_code
		item.item_name = item_code
		item.description = (
			(component.model_specification or "") + " " + (component.component_description or "")
		)
		item.item_group = item_group
		item.stock_uom = uom
		item.is_stock_item = frappe.utils.cint(entry.get("is_stock_item"))
		item.is_purchase_item = 1
		item.insert()
		links.append(
			{"table": "item_components", "row": component.name, "field": "item_code", "value": item.name}
		)
		links.append({"table": "item_components", "row": component.name, "field": "uom", "value": uom})
	for link in links:
		table = link.get("table") or ""
		field = link.get("field")
		value = link.get("value")
		target = doc
		if table:
			if table not in child_fields or field not in child_fields[table]:
				frappe.throw("Unsupported child mapping.")
			target = None
			for row in doc.get(table):
				if row.name == link.get("row"):
					target = row
			if not target:
				frappe.throw("Assessment row not found.")
			master_type = child_fields[table][field]
		else:
			if field not in parent_fields:
				frappe.throw("Unsupported master mapping.")
			master_type = parent_fields[field]
		master = frappe.get_doc(master_type, value)
		master.check_permission("read")
		if master_type in ["Supplier", "Item"] and master.disabled:
			frappe.throw("Disabled master cannot be selected.")
		if master_type == "Account" and (master.company != doc.company or master.is_group):
			frappe.throw("Select a ledger account of the assessment company.")
		target.set(field, value)
	if payload.get("remember"):
		for pair in [("supplier", "supplier_name"), ("clearing_agent", "clearing_agent_name")]:
			if doc.get(pair[0]) and doc.get(pair[1]):
				supplier = frappe.get_doc("Supplier", doc.get(pair[0]))
				alias = doc.get(pair[1]).strip()
				if supplier.custom_tra_assessment_name and supplier.custom_tra_assessment_name != alias:
					frappe.throw(
						"Supplier already has a different TRA name. Review the existing alias or save without remembering."
					)
				if not supplier.custom_tra_assessment_name:
					supplier.check_permission("write")
					supplier.custom_tra_assessment_name = alias
					supplier.save()
		if doc.supplier:
			for row in doc.item_components:
				if row.item_code:
					parts = []
					for value in [row.component_description, row.model_specification]:
						if value:
							parts.append(value)
					alias = " | ".join(parts)
					if alias:
						item = frappe.get_doc("Item", row.item_code)
						found = False
						empty = None
						for supplier_row in item.supplier_items:
							if supplier_row.supplier == doc.supplier:
								if supplier_row.custom_tra_assessment_name == alias:
									found = True
								elif not supplier_row.custom_tra_assessment_name and not empty:
									empty = supplier_row
						if not found:
							item.check_permission("write")
							if empty:
								empty.custom_tra_assessment_name = alias
							else:
								item.append(
									"supplier_items",
									{"supplier": doc.supplier, "custom_tra_assessment_name": alias},
								)
							item.save()
	doc.save()
	if frappe.utils.cint(payload.get("remember_tax_defaults")):
		remember_defaults(doc)
	return {"name": doc.name}


@frappe.whitelist(methods=["POST"])
def tra_create_landed_cost_voucher(assessment=None, receipts=None):
	assessment = frappe.get_doc("TRA Customs Assessment", assessment)
	assessment.check_permission("read")
	assessment.check_permission("write")
	# Serialize creation per assessment, including concurrent requests.
	frappe.db.get_value("TRA Customs Assessment", assessment.name, "name", for_update=True)
	assessment.reload()
	assessment.check_permission("write")
	if assessment.docstatus == 2 or assessment.assessment_stage != "Assessed":
		frappe.throw("An assessed, non-cancelled customs assessment is required.")
	missing = []
	for field in [
		"company",
		"supplier",
		"purchase_order",
		"import_file",
		"assessment_currency",
		"invoice_currency",
	]:
		if not assessment.get(field):
			missing.append(field)
	if assessment.clearing_agent_name and not assessment.clearing_agent:
		missing.append("Clearing Agent")
	for field in [
		"country_of_last_consignment",
		"trading_country",
		"country_of_export",
		"country_of_destination",
		"delivery_term",
		"weight_uom",
	]:
		if not assessment.get(field):
			missing.append(field)
	for pair in [
		("freight_charges", "freight_currency"),
		("insurance", "insurance_currency"),
		("other_charges", "other_charges_currency"),
		("deductions", "deductions_currency"),
	]:
		if frappe.utils.flt(assessment.get(pair[0])) and not assessment.get(pair[1]):
			missing.append(pair[1])
	if not assessment.customs_items or not assessment.item_components or not assessment.item_taxes:
		missing.append("Customs items, components and taxes")
	for row in assessment.customs_items:
		if not row.customs_tariff_number:
			missing.append("HS code mapping: item " + str(row.customs_item_number))
	for row in assessment.item_components:
		if not row.item_code or not row.uom:
			missing.append(
				"Item and UOM: component " + str(row.customs_item_number) + "/" + str(row.component_number)
			)
	for row in assessment.item_taxes:
		if not row.tax_type:
			missing.append("Tax type: row " + str(row.idx))
		if frappe.utils.flt(row.assessed_amount) > 0:
			if row.accounting_treatment not in [
				"Capitalizable",
				"Recoverable",
				"Partially Recoverable",
				"Expense",
			]:
				missing.append("Tax classification: row " + str(row.idx))
			if not row.account_head:
				missing.append("Tax account: row " + str(row.idx))
			else:
				account = frappe.get_doc("Account", row.account_head)
				account.check_permission("read")
				if account.company != assessment.company or account.is_group:
					missing.append("Valid company tax account: row " + str(row.idx))
	if missing:
		frappe.throw(
			"Complete all required master and transaction mappings before generating a Landed Cost Voucher: "
			+ ", ".join(missing)
		)
	po = frappe.get_doc("Purchase Order", assessment.purchase_order)
	po.check_permission("read")
	imp = frappe.get_doc("Import File", assessment.import_file)
	imp.check_permission("read")
	if po.docstatus != 1 or po.company != assessment.company or po.supplier != assessment.supplier:
		frappe.throw("Purchase Order must be submitted and match the assessment company and supplier.")
	if not imp.supplier_name or imp.supplier_name != assessment.supplier:
		frappe.throw("Import File supplier differs from the assessment supplier.")
	if not imp.tansad_no or imp.tansad_no != assessment.tansad_number:
		frappe.throw("Import File TANSAD number differs from the assessment.")
	if imp.bl_number and assessment.bill_of_lading and imp.bl_number != assessment.bill_of_lading:
		frappe.throw("Import File bill of lading differs from the assessment.")
	currency = frappe.db.get_value("Company", assessment.company, "default_currency")
	if currency != assessment.assessment_currency:
		frappe.throw("Assessment currency must match company currency for automatic landed cost creation.")
	existing = frappe.get_list(
		"Landed Cost Voucher",
		filters={"custom_tra_customs_assessment": assessment.name, "docstatus": ["!=", 2]},
		fields=["name"],
		limit_page_length=2,
	)
	if existing:
		return {"name": existing[0].name, "existing": 1}
	else:
		if frappe.db.exists(
			"Landed Cost Voucher", {"custom_tra_customs_assessment": assessment.name, "docstatus": ["!=", 2]}
		):
			frappe.throw("An existing voucher must be reviewed by an authorized user.")
		# Existing import expenses require explicit reconciliation before capitalization.
		for source in ("Purchase Invoice", "Journal Entry", "Landed Cost Voucher"):
			if frappe.db.exists(source, {"import_file": assessment.import_file, "docstatus": 1}):
				frappe.throw(
					"Submitted import costs already exist. Reconcile them before creating an assessment voucher."
				)
		receipt_names = frappe.parse_json(receipts or "[]")
		if not receipt_names or len(receipt_names) != len(set(receipt_names)):
			frappe.throw("Select distinct submitted Purchase Receipts.")
		mapped_items = []
		for component in assessment.item_components:
			if not component.item_code:
				frappe.throw("Map every assessment component to an Item first.")
			if component.item_code not in mapped_items:
				mapped_items.append(component.item_code)
		if not mapped_items:
			frappe.throw("No mapped components.")
		voucher = frappe.new_doc("Landed Cost Voucher")
		voucher.company = assessment.company
		voucher.posting_date = frappe.utils.today()
		voucher.import_file = assessment.import_file
		voucher.custom_tra_customs_assessment = assessment.name
		voucher.distribute_charges_based_on = "Distribute Manually"
		received_items = []
		receipt_rows = {}
		for receipt_name in receipt_names:
			receipt = frappe.get_doc("Purchase Receipt", receipt_name)
			receipt.check_permission("read")
			if (
				receipt.docstatus != 1
				or receipt.company != assessment.company
				or receipt.supplier != assessment.supplier
				or receipt.is_return
			):
				frappe.throw("Invalid Purchase Receipt: " + receipt.name)
			voucher.append(
				"purchase_receipts",
				{
					"receipt_document_type": "Purchase Receipt",
					"receipt_document": receipt.name,
					"supplier": receipt.supplier,
					"posting_date": receipt.posting_date,
					"grand_total": receipt.base_grand_total,
				},
			)
			for row in receipt.items:
				receipt_rows[(receipt.name, row.name)] = row
				if row.purchase_order != po.name:
					frappe.throw("Receipt includes a row from a different Purchase Order: " + receipt.name)
				if row.item_code not in mapped_items:
					frappe.throw("Receipt contains items outside this assessment: " + row.item_code)
				if row.qty <= 0:
					frappe.throw("Receipt quantities must be positive.")
				if row.item_code not in received_items:
					received_items.append(row.item_code)
		for code in mapped_items:
			if code not in received_items:
				frappe.throw("No selected receipt for assessment item " + code)
		charges = {}
		for row in assessment.item_taxes:
			amount = frappe.utils.flt(row.capitalizable_amount)
			if amount > 0:
				if not row.account_head:
					frappe.throw("Map the landed cost account for tax " + row.tax_type)
				account = frappe.get_doc("Account", row.account_head)
				account.check_permission("read")
				if (
					account.company != assessment.company
					or account.is_group
					or account.account_type == "Stock"
					or account.account_currency != currency
				):
					frappe.throw("Invalid company-currency landed cost account: " + account.name)
				key = (row.tax_type, row.account_head)
				charges[key] = charges.get(key, 0) + amount
		if not charges:
			frappe.throw("No classified capitalizable customs charges.")
		for key in charges:
			voucher.append(
				"taxes",
				{
					"expense_account": key[1],
					"description": "TRA " + key[0] + " / " + assessment.tansad_number,
					"account_currency": currency,
					"exchange_rate": 1,
					"amount": charges[key],
				},
			)
		voucher.get_items_from_purchase_receipts()
		if not voucher.items:
			frappe.throw("No eligible stock or fixed asset receipt items.")
		allocation_rows = []
		for row in voucher.items:
			source = receipt_rows.get((row.receipt_document, row.purchase_receipt_item))
			if not source or source.item_code != row.item_code:
				frappe.throw("Landed cost receipt item cannot be matched to the selected receipt.")
			allocation_rows.append(
				{
					"item_code": row.item_code,
					"uom": source.uom,
					"qty": source.qty,
					"amount": row.amount,
				}
			)
		try:
			allocations = allocate_by_item(
				assessment.item_components,
				assessment.item_taxes,
				allocation_rows,
				voucher.items[0].precision("applicable_charges"),
			)
		except ValueError as exc:
			frappe.throw(str(exc))
		for row, amount in zip(voucher.items, allocations, strict=True):
			row.applicable_charges = float(amount)
		voucher.insert()
		voucher.validate_applicable_charges_for_item()
		return {"name": voucher.name, "existing": 0}
