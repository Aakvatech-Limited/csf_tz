"""csf_tz must give way to vfd_tz where both are installed on one site."""

from unittest.mock import patch

import frappe
from frappe.tests import UnitTestCase

from csf_tz.patches.custom_fields import vfd_providers_updated_custom_fields as field_patch
from csf_tz.vfd_support import utils as vfd_utils

BOTH_APPS = ["frappe", "erpnext", "csf_tz", "vfd_tz"]
CSF_TZ_ONLY = ["frappe", "erpnext", "csf_tz"]


class TestPostingInfoField(UnitTestCase):
	def sales_invoice_fields(self, installed_apps):
		with (
			patch.object(field_patch.frappe, "get_installed_apps", return_value=installed_apps),
			patch.object(field_patch, "create_custom_fields") as create,
		):
			field_patch.execute()
		return [field["fieldname"] for field in create.call_args.args[0]["Sales Invoice"]]

	def test_field_is_left_to_vfd_tz_when_installed(self):
		fields = self.sales_invoice_fields(BOTH_APPS)
		self.assertNotIn("vfd_posting_info", fields)
		self.assertIn("vfd_cust_id", fields)

	def test_field_is_created_without_vfd_tz(self):
		self.assertIn("vfd_posting_info", self.sales_invoice_fields(CSF_TZ_ONLY))


class TestCompanyPostsThroughVfdTz(UnitTestCase):
	def check(self, installed_apps, registration):
		with (
			patch.object(vfd_utils.frappe, "get_installed_apps", return_value=installed_apps),
			patch.object(vfd_utils.frappe.db, "exists", return_value=registration) as exists,
		):
			return vfd_utils.company_posts_through_vfd_tz("Test Co"), exists

	def test_needs_an_active_registration(self):
		self.assertTrue(self.check(BOTH_APPS, "REG-1")[0])
		self.assertFalse(self.check(BOTH_APPS, None)[0])

	def test_registration_is_not_queried_without_vfd_tz(self):
		result, exists = self.check(CSF_TZ_ONLY, "REG-1")
		self.assertFalse(result)
		exists.assert_not_called()


class TestNoDoublePosting(UnitTestCase):
	def setUp(self):
		self.invoice = frappe._dict(
			name="SINV-1",
			company="Test Co",
			docstatus=1,
			vfd_status="Pending",
			is_not_vfd_invoice=0,
			is_return=0,
			is_auto_generate_vfd=1,
		)
		guard = patch.object(vfd_utils, "company_posts_through_vfd_tz", return_value=True)
		provider = patch.object(vfd_utils, "get_company_vfd_provider")
		guard.start()
		self.provider = provider.start()
		self.addCleanup(patch.stopall)

	def test_submit_is_skipped_silently(self):
		vfd_utils.autogenerate_vfd(self.invoice, "on_submit")
		self.provider.assert_not_called()

	def test_button_explains_why_nothing_is_sent(self):
		with self.assertRaisesRegex(frappe.ValidationError, "active VFD Registration"):
			vfd_utils.generate_tra_vfd("SINV-1", sinv_doc=self.invoice)
		self.provider.assert_not_called()

	def test_scheduler_skips_the_company(self):
		self.addCleanup(frappe.local.flags.pop, "vfd_posting", None)
		with (
			patch.object(vfd_utils.frappe, "get_all", return_value=["Test Co"]),
			patch.object(vfd_utils.frappe.db, "exists") as exists,
			patch.object(vfd_utils, "post_invoice") as post_invoice,
		):
			vfd_utils.posting_all_vfd_invoices()
		exists.assert_not_called()
		post_invoice.assert_not_called()
