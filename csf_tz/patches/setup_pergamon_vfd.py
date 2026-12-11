"""Idempotent Pergamon provider setup during install and migrate."""

import frappe


def execute():
	"""Register a sandbox provider without creating company settings."""
	if not frappe.db.exists("DocType", "Pergamon VFD Settings"):
		return
	if frappe.db.exists("VFD Provider", {"vfd_provider_settings": "Pergamon VFD Settings"}):
		return
	# The canonical name may already be in use by a different site configuration.
	if frappe.db.exists("VFD Provider", "Pergamon"):
		return

	frappe.get_doc(
		{
			"doctype": "VFD Provider",
			"vfd_provider": "Pergamon",
			"vfd_provider_settings": "Pergamon VFD Settings",
			"sandbox": 1,
		}
	).insert(ignore_permissions=True)
