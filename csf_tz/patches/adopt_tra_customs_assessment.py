"""Adopt prototype DocType metadata without dropping transaction tables."""

import frappe

NAMES = (
	"Customs Assessment Valuation",
	"Customs Assessment Item",
	"Customs Assessment Component",
	"Customs Assessment Tax",
	"Customs Assessment Reference",
	"Customs Tax Type",
	"TRA Customs Assessment",
)


def execute():
	for name in NAMES:
		meta = frappe.db.get_value("DocType", name, ["custom", "module"], as_dict=True)
		if not meta or not meta.custom:
			continue
		if meta.module != "CSF TZ":
			frappe.throw(f"Cannot adopt {name}: existing custom DocType belongs to another module.")
		# Keep the table, document names and child row references unchanged.
		frappe.db.set_value("DocType", name, "custom", 0, update_modified=False)
		frappe.clear_cache(doctype=name)
