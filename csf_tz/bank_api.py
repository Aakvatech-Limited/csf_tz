"""Deprecated NMB endpoints.

The NMB fee integration lives in edu_tz.edu_tz.nmb.api. These entry points stay
because NMB stores the callback URL of invoices submitted before the move.
"""

from hmac import compare_digest

import frappe
from frappe import _


def require_nmb_authentication():
	"""Fail closed unless the bank (or trusted gateway) supplies the inbound secret."""
	expected = frappe.conf.get("nmb_inbound_secret")
	provided = frappe.request.headers.get("X-NMB-Webhook-Secret", "")
	if (
		not isinstance(expected, str)
		or len(expected) < 32
		or not compare_digest(expected.encode("utf-8"), provided.encode("utf-8"))
	):
		frappe.throw(_("Unauthorized NMB request"), frappe.PermissionError)


def get_callback_handler(name: str):
	if "edu_tz" not in frappe.get_installed_apps():
		frappe.throw(_("NMB fee callbacks moved to the edu_tz app. Install edu_tz to process them."))
	from edu_tz.edu_tz.nmb import api

	return getattr(api, name)


# nosemgrep: guest-whitelisted-method -- NMB uses independently authenticated webhook requests
@frappe.whitelist(allow_guest=True)
def receive_callback(*args, **kwargs):
	require_nmb_authentication()
	return get_callback_handler("receive_callback")(*args, **kwargs)


# nosemgrep: guest-whitelisted-method -- NMB uses independently authenticated webhook requests
@frappe.whitelist(allow_guest=True)
def receive_validate_reference(*args, **kwargs):
	require_nmb_authentication()
	return get_callback_handler("receive_validate_reference")(*args, **kwargs)
