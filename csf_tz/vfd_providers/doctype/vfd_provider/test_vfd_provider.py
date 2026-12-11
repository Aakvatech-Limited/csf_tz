# Copyright (c) 2023, Aakvatech Limited and Contributors
# See license.txt

from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase

from csf_tz.vfd_providers.doctype.vfd_provider.vfd_provider import PROVIDER_DEFAULTS

DIRM_SETTINGS = "DIRM VFD Settings"
PERGAMON_SETTINGS = "Pergamon VFD Settings"
PERGAMON_SETUP = "csf_tz.patches.setup_pergamon_vfd.execute"
PERGAMON_SANDBOX_URL = "https://sandbox.example.com/api"
PERGAMON_PRODUCTION_URL = "https://production.example.com/api"
DIRM_TEST_URL = "https://dirmvfd.co.tz/api_demo"
DIRM_LIVE_URL = "https://dirmvfd.co.tz/api_live"
MANUAL_URL = "https://vfd.example.com/api"

test_ignore = ["Company", "Cost Center"]


def get_provider(**values):
	provider = frappe.new_doc("VFD Provider")
	provider.vfd_provider = f"Example VFD {frappe.generate_hash(length=6)}"
	provider.vfd_provider_settings = DIRM_SETTINGS
	provider.update(values)
	return provider


class TestVFDProvider(IntegrationTestCase):
	def test_sandbox_uses_the_test_url_of_the_selected_provider(self):
		provider = get_provider(sandbox=1).insert()
		self.assertEqual(provider.base_url, DIRM_TEST_URL)

	def test_live_url_is_used_when_sandbox_is_off(self):
		provider = get_provider(sandbox=0).insert()
		self.assertEqual(provider.base_url, DIRM_LIVE_URL)

	def test_toggling_sandbox_switches_base_url(self):
		provider = get_provider(sandbox=0).insert()

		provider.sandbox = 1
		provider.save()
		self.assertEqual(provider.base_url, DIRM_TEST_URL)

		provider.sandbox = 0
		provider.save()
		self.assertEqual(provider.base_url, DIRM_LIVE_URL)

	def test_endpoints_are_added_on_insert(self):
		provider = get_provider(sandbox=1).insert()

		self.assertEqual(
			{row.key: row.value for row in provider.attributes},
			{
				"get_token": "/api/v1/session/get_token",
				"post_receipt": "/api/v1/receipts/post",
			},
		)

	def test_an_entered_endpoint_is_not_overwritten(self):
		provider = get_provider(sandbox=1)
		provider.append("attributes", {"key": "post_receipt", "value": "/custom/post"})
		provider.insert()

		self.assertEqual(provider.get_endpoint("post_receipt"), "/custom/post")
		self.assertEqual(provider.get_endpoint("get_token"), "/api/v1/session/get_token")

	def test_unknown_provider_keeps_the_url_that_was_entered(self):
		provider = get_provider(
			vfd_provider_settings="Total VFD Setting", base_url=MANUAL_URL, sandbox=1
		).insert()

		self.assertEqual(provider.base_url, MANUAL_URL)
		self.assertEqual(provider.attributes, [])

	def test_missing_endpoint_throws(self):
		provider = get_provider(sandbox=1).insert()
		self.assertRaises(frappe.ValidationError, provider.get_endpoint, "z_report")


class TestPergamonProviderSetup(IntegrationTestCase):
	def setUp(self):
		super().setUp()
		# Both hooks normally run before the tests. Isolate the provider slot within this transaction.
		savepoint = "pergamon_provider_setup"
		frappe.db.savepoint(savepoint)
		self.addCleanup(frappe.db.rollback, save_point=savepoint)
		frappe.db.delete("VFD Provider", {"vfd_provider_settings": PERGAMON_SETTINGS})
		frappe.db.delete("VFD Provider", {"name": "Pergamon"})
		frappe.db.delete("VFD Provider Attribute", {"parenttype": "VFD Provider", "parent": "Pergamon"})

		config = patch.dict(
			frappe.local.conf,
			{"pergamon_production_url": "", "pergamon_sandbox_url": PERGAMON_SANDBOX_URL},
		)
		config.start()
		self.addCleanup(config.stop)

	def run_provider_setup_hook(self, hook):
		self.assertIn(PERGAMON_SETUP, frappe.get_hooks(hook, app_name="csf_tz"))
		frappe.get_attr(PERGAMON_SETUP)()

	def assert_sandbox_provider(self, expected_url=PERGAMON_SANDBOX_URL):
		provider = frappe.get_doc("VFD Provider", "Pergamon")
		self.assertEqual(provider.vfd_provider_settings, PERGAMON_SETTINGS)
		self.assertEqual(provider.sandbox, 1)
		self.assertEqual(provider.base_url, expected_url)
		self.assertEqual(provider.get_endpoint("post_receipt"), "/invoices")
		return provider

	def test_install_hook_seeds_sandbox_without_production_configuration(self):
		settings_count = frappe.db.count(PERGAMON_SETTINGS)
		with patch.dict(frappe.local.conf, {"pergamon_sandbox_url": ""}):
			self.run_provider_setup_hook("after_install")

		self.assert_sandbox_provider(PROVIDER_DEFAULTS[PERGAMON_SETTINGS]["test_url"])
		self.assertEqual(frappe.db.count(PERGAMON_SETTINGS), settings_count)

	def test_migrate_hook_creates_missing_provider_once(self):
		self.run_provider_setup_hook("after_migrate")
		original = self.assert_sandbox_provider().as_dict()

		self.run_provider_setup_hook("after_migrate")
		self.assertEqual(frappe.db.count("VFD Provider", {"vfd_provider_settings": PERGAMON_SETTINGS}), 1)
		self.assertEqual(self.assert_sandbox_provider().as_dict(), original)

	def test_migrate_preserves_renamed_production_provider_without_site_configuration(self):
		with patch.dict(frappe.local.conf, {"pergamon_production_url": PERGAMON_PRODUCTION_URL}):
			provider = get_provider(vfd_provider_settings=PERGAMON_SETTINGS, sandbox=0)
			provider.append("attributes", {"key": "post_receipt", "value": "/custom/invoices"})
			provider.insert()

		original = frappe.get_doc("VFD Provider", provider.name).as_dict()
		self.run_provider_setup_hook("after_migrate")
		self.assertEqual(frappe.get_doc("VFD Provider", provider.name).as_dict(), original)
		self.assertFalse(frappe.db.exists("VFD Provider", "Pergamon"))

	def test_migrate_preserves_a_different_provider_using_the_default_name(self):
		provider = get_provider(vfd_provider="Pergamon").insert()
		original = frappe.get_doc("VFD Provider", provider.name).as_dict()
		self.run_provider_setup_hook("after_migrate")
		self.assertEqual(frappe.get_doc("VFD Provider", provider.name).as_dict(), original)

	def test_new_pergamon_provider_defaults_to_sandbox(self):
		provider = get_provider(vfd_provider_settings=PERGAMON_SETTINGS).insert()
		self.assertEqual(provider.sandbox, 1)
		self.assertEqual(provider.base_url, PERGAMON_SANDBOX_URL)

	def test_production_activation_requires_production_url(self):
		self.run_provider_setup_hook("after_install")
		for disabled in (0, "0"):
			with self.subTest(sandbox=disabled):
				provider = self.assert_sandbox_provider()
				provider.sandbox = disabled
				with self.assertRaisesRegex(frappe.ValidationError, "Configure pergamon_production_url"):
					provider.save()

		self.assert_sandbox_provider()
