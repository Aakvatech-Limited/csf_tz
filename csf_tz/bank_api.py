# Copyright (c) 2020, Youssef Restom and contributors
# For license information, please see license.txt


import binascii
import json
import os
from datetime import datetime
from time import sleep
from urllib.parse import quote, urlparse, urlunparse

from hmac import compare_digest
from math import isfinite

import frappe
import requests
from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry
from frappe import _
from frappe.query_builder.functions import Coalesce, IfNull, Max, Sum
from frappe.utils import cint, flt, get_host_name
from frappe.utils.background_jobs import enqueue
from frappe.utils.password import get_decrypted_password

from csf_tz.csf_tz.doctype.csf_api_response_log.csf_api_response_log import add_log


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


def validate_callback_token(doc_info, token):
	if not doc_info or not doc_info.get("name") or not isinstance(token, str) or not token:
		frappe.throw(_("Invalid NMB callback"), frappe.PermissionError)
	if not frappe.get_value("Company", doc_info["company"], "send_fee_details_to_bank"):
		frappe.throw(_("Invalid NMB callback"), frappe.PermissionError)
	expected = frappe.get_value(doc_info["doctype"], doc_info["name"], "callback_token")
	if not isinstance(expected, str) or not expected or not compare_digest(
		expected.encode("utf-8"), token.encode("utf-8")
	):
		frappe.throw(_("Invalid NMB callback"), frappe.PermissionError)


class ToObject:
	def __init__(self, data):
		self.__dict__ = json.loads(data)


def set_callback_token(doc, method):
	send_fee_details_to_bank = frappe.get_value("Company", doc.company, "send_fee_details_to_bank") or 0
	if not send_fee_details_to_bank:
		return
	doc.callback_token = binascii.hexlify(os.urandom(14)).decode()
	series = frappe.get_value("Company", doc.company, "nmb_series") or ""
	if not series:
		frappe.throw(_(f"Please set NMB User Series in Company {doc.company}"))
	reference = str(series) + "F" + str(doc.name)
	if not doc.abbr:
		doc.abbr = frappe.get_value("Company", doc.company, "abbr") or ""
	doc.bank_reference = reference.replace("-", "").replace("FEE" + doc.abbr, "")
	if method == "invoice_submission":
		doc.save()
		frappe.db.commit()


def get_nmb_token(company):
	url = frappe.get_value("Company", company, "nmb_url")
	if not url:
		frappe.throw(_(f"Please set NMB URL in Company {company}"))
	url = url + "auth"
	username = frappe.get_value("Company", company, "nmb_username")
	if not username:
		frappe.throw(_(f"Please set NMB User Name in Company {company}"))
	password = get_decrypted_password("Company", company, "nmb_password")
	if not password:
		frappe.throw(_(f"Please set NMB Password in Company {company}"))
	data = {
		"username": username,
		"password": password,
	}
	for i in range(3):
		try:
			r = requests.post(url, data=json.dumps(data), timeout=5)
			r.raise_for_status()
			frappe.logger().debug({"get_nmb_token webhook_success": r.text})
			if json.loads(r.text):
				add_log(
					request_type="NMB token",
					request_url=url,
					request_header="no header",
					request_body=json.dumps(data),
					response_data=json.loads(r.text),
				)
			if json.loads(r.text)["status"] == 1:
				return json.loads(r.text)["token"]
			else:
				frappe.throw(json.loads(r.text))
		except Exception as e:
			frappe.logger().debug({"get_nmb_token webhook_error": e, "try": i + 1})
			sleep(3 * i + 1)
			if i != 2:
				continue
			else:
				raise e


def send_nmb(method, data, company):
	url = frappe.get_value("Company", company, "nmb_url")
	if not url:
		frappe.throw(_(f"Please set NMB URL in Company {company}"))
	data["token"] = get_nmb_token(company)
	url = url + str(method)
	for i in range(3):
		try:
			r = requests.post(url, data=json.dumps(data), timeout=5)
			r.raise_for_status()
			frappe.logger().debug({"send_nmb webhook_success": r.text})
			if json.loads(r.text):
				add_log(
					request_type="NMB " + method,
					request_url=url,
					request_header="no header",
					request_body=json.dumps(data),
					response_data=json.loads(r.text),
				)
			if json.loads(r.text)["status"] == 1:
				frappe.msgprint("Response from bank:<br><hr>" + json.loads(r.text)["description"])
				return json.loads(r.text)
			else:
				print(json.loads(r.text)["description"])
				if json.loads(r.text)["description"] == "Duplicate Invoice Number":
					return json.loads(r.text)
				frappe.msgprint("Error detected at bank:<br><hr>" + json.loads(r.text)["description"])
				frappe.throw(json.loads(r.text))
		except Exception as e:
			frappe.logger().debug({"send_nmb webhook_error": e, "try": i + 1})
			sleep(3 * i + 1)
			if i != 2:
				continue
			else:
				raise e


@frappe.whitelist()
def invoice_submission(doc=None, method=None, fees_name=None):
	send_fee_details_to_bank = frappe.get_value("Company", doc.company, "send_fee_details_to_bank") or 0

	partial_payment = frappe.get_value("Edu Tz Settings", "Edu Tz Settings", "partial_payment")

	# Handle None case and convert to string for bank API
	if partial_payment is None or not partial_payment:
		partial_payment = "FALSE"
	else:
		partial_payment = "TRUE"

	if not send_fee_details_to_bank:
		return
	if not doc and fees_name:
		doc = frappe.get_doc("Fees", fees_name)
	if not doc.callback_token:
		frappe.msgprint(
			_("This fee is not set with a token to be sent to the Bank. Generating the token..."),
			alert=True,
		)
		set_callback_token(doc, "invoice_submission")
	series = frappe.get_value("Company", doc.company, "nmb_series") or ""
	if not series:
		frappe.throw(_(f"Please set NMB User Series in Company {doc.company}"))
	data = {
		"reference": doc.bank_reference,
		"student_name": doc.student_name,
		"student_id": doc.student,
		"amount": doc.grand_total,
		"type": "Fees Invoice",
		"code": 10,
		"allow_partial": partial_payment,
		"callback_url": "https://"
		+ get_host_name()
		+ "/api/method/csf_tz.bank_api.receive_callback?token="
		+ doc.callback_token,
	}
	send_nmb("invoice_submission", data, doc.company)


@frappe.whitelist(allow_guest=True)
def receive_callback(*args, **kwargs):
	require_nmb_authentication()
	r = frappe.request
	# http_method = r.method
	body = r.get_data()
	# headers = r.headers
	message = {}
	if body:
		data = body.decode("utf-8")
		msgs = ToObject(data)
		atr_list = list(msgs.__dict__)
		for atr in atr_list:
			if getattr(msgs, atr):
				message[atr] = getattr(msgs, atr)
	else:
		frappe.throw("This has no body!")
	message = {key: value for key, value in message.items() if key in (
		"reference", "timestamp", "receipt", "amount", "customer_name", "account_number", "token", "channel"
	)}
	message["fees_token"] = r.args.get("token", "")
	validate_callback_token(get_fee_info(message.get("reference")), message["fees_token"])
	amount = flt(message.get("amount"))
	if not isfinite(amount) or amount <= 0:
		frappe.throw(_("Invalid NMB payment amount"))
	message["doctype"] = "NMB Callback"
	nmb_doc = frappe.get_doc(message)

	if nmb_doc.insert(ignore_permissions=True):
		frappe.response["status"] = 1
		frappe.response["description"] = "success"
	else:
		frappe.response["description"] = "insert failed"
		frappe.response["http_status_code"] = 409

	enqueue(
		method=make_payment_entry,
		queue="short",
		timeout=10000,
		is_async=True,
		enqueue_after_commit=True,
		kwargs=nmb_doc,
	)


def make_payment_entry(method="callback", **kwargs):
	for _key, value in kwargs.items():
		nmb_doc = value
		doc_info = get_fee_info(nmb_doc.reference)
		validate_callback_token(doc_info, nmb_doc.fees_token)

		nmb_amount = flt(nmb_doc.amount)
		frappe.flags.ignore_account_permission = True
		if doc_info["doctype"] == "Fees":
			if method == "callback":
				frappe.set_user("Administrator")
			fees_name = doc_info["name"]
			bank_reference, receivable_account = frappe.get_value(
				"Fees", fees_name, ["bank_reference", "receivable_account"]
			)
			if bank_reference == nmb_doc.reference:
				payment_entry = get_payment_entry(
					"Fees",
					fees_name,
					party_amount=nmb_amount,
					bank_amount=nmb_amount,
					party_type="Student",
					payment_type="Receive",
				)
				payment_entry.update(
					{
						"payment_date": nmb_doc.timestamp,
						"posting_date": nmb_doc.timestamp,
						"reference_no": nmb_doc.reference,
						"reference_date": nmb_doc.timestamp,
						"remarks": "Payment Entry against {} {} via NMB Bank Payment {}".format(
							"Fees", fees_name, nmb_doc.reference
						),
						"paid_from": receivable_account,
						"party_account": receivable_account,
					}
				)
				payment_entry.flags.ignore_permissions = True
				# payment_entry.references = []
				# payment_entry.set_missing_values()
				payment_entry.save()
				payment_entry.submit()
			return nmb_doc

		elif doc_info["doctype"] == "Student Applicant Fees":
			doc = frappe.get_doc("Student Applicant Fees", doc_info["name"])
			# Below remarked after introducing VFD in AV solutions
			# jl_rows = []
			# debit_row = dict(
			#     account=accounts["bank"],
			#     debit_in_account_currency=nmb_amount,
			#     account_currency=accounts["currency"],
			#     cost_center=doc.cost_center,
			# )
			# jl_rows.append(debit_row)

			# credit_row_1 = dict(
			#     account=accounts["income"],
			#     credit_in_account_currency=nmb_amount,
			#     account_currency=accounts["currency"],
			#     cost_center=doc.cost_center,
			# )
			# jl_rows.append(credit_row_1)

			# user_remark = (
			#     "Journal Entry against {0} {1} via NMB Bank Payment {2}".format(
			#         "Student Applicant Fees", doc_info["name"], nmb_doc.reference
			#     )
			# )
			# jv_doc = frappe.get_doc(
			#     dict(
			#         doctype="Journal Entry",
			#         posting_date=nmb_doc.timestamp,
			#         accounts=jl_rows,
			#         company=doc.company,
			#         multi_currency=0,
			#         user_remark=user_remark,
			#     )
			# )

			# jv_doc.flags.ignore_permissions = True
			# frappe.flags.ignore_account_permission = True
			# jv_doc.save()
			# jv_doc.submit()
			# jv_url = frappe.utils.get_url_to_form(jv_doc.doctype, jv_doc.name)
			# si_msgprint = "Journal Entry Created <a href='{0}'>{1}</a>".format(
			#     jv_url, jv_doc.name
			# )
			# frappe.msgprint(_(si_msgprint))
			auto_approve_student_applicant(doc, nmb_doc)
			return nmb_doc


def auto_approve_student_applicant(fee_doc, nmb_doc):
	"""Approve the Student Applicant for Program Enrollment once its registration fee is paid.

	Controlled by Edu Tz Settings: "Enable Auto Program Enrollment" switches this on, and
	"Partial Payment" (the same setting sent to the bank) decides whether any payment is enough
	or the full registration fee is required. Applicants can always be approved or rejected manually.
	"""
	settings = "Edu Tz Settings"
	if not cint(frappe.get_value(settings, settings, "enable_auto_program_enrollment")):
		return
	allow_partial = cint(frappe.get_value(settings, settings, "partial_payment"))

	applicant = frappe.get_doc("Student Applicant", fee_doc.student)
	nmb_amount = flt(nmb_doc.amount)

	# only applicants waiting for the fee; never override a manual approval, rejection or admission
	if applicant.application_status != "Awaiting Registration Fees":
		applicant.add_comment(
			"Comment",
			_(
				"Registration fee payment of {0} received (bank receipt {1}) while status is {2}. "
				"Not auto-approved, please review."
			).format(nmb_amount, nmb_doc.receipt, applicant.application_status),
		)
		return

	# the callback being processed may not be committed yet, so add it separately; count each receipt once
	nmb_callback = frappe.qb.DocType("NMB Callback")
	receipts = (
		frappe.qb.from_(nmb_callback)
		.select(Max(nmb_callback.amount).as_("amount"))
		.where(nmb_callback.reference == nmb_doc.reference)
		.where(IfNull(nmb_callback.receipt, "") != (nmb_doc.receipt or ""))
		.groupby(nmb_callback.receipt)
	).as_("receipts")
	previous = (frappe.qb.from_(receipts).select(Coalesce(Sum(receipts.amount), 0))).run()[0][0]
	total_paid = flt(previous) + nmb_amount
	fully_paid = total_paid >= flt(fee_doc.grand_total)

	if not fully_paid and not allow_partial:
		applicant.add_comment(
			"Comment",
			_(
				"Partial registration fee payment received: {0} of {1} (bank receipt {2}). "
				"Waiting for full payment before auto-approval."
			).format(total_paid, fee_doc.grand_total, nmb_doc.receipt),
		)
		return

	frappe.db.set_value(
		"Student Applicant",
		applicant.name,
		{"application_status": "Approved", "paid": 1 if fully_paid else 0},
	)
	applicant.add_comment(
		"Comment",
		_(
			"Auto-approved for Program Enrollment after registration fee payment of {0} of {1} "
			"(bank receipt {2})."
		).format(total_paid, fee_doc.grand_total, nmb_doc.receipt),
	)


@frappe.whitelist(allow_guest=True)
def receive_validate_reference(*args, **kwargs):
	require_nmb_authentication()
	r = frappe.request
	# uri = url_fix(r.url.replace("+"," "))
	# http_method = r.method
	body = r.get_data()
	# headers = r.headers
	message = {}
	if body:
		data = body.decode("utf-8")
		msgs = ToObject(data)
		atr_list = list(msgs.__dict__)
		for atr in atr_list:
			if getattr(msgs, atr):
				message[atr] = getattr(msgs, atr)
	else:
		frappe.throw("This has no body!")

	doc_info = get_fee_info(message.get("reference"))
	if doc_info and doc_info.get("name") and frappe.get_value("Company", doc_info["company"], "send_fee_details_to_bank"):
		doc = frappe.get_doc(doc_info["doctype"], doc_info["name"])
		response = dict(
			status=1,
			reference=doc.bank_reference,
			student_name=doc.student_name,
			student_id=doc.student,
			amount=doc.grand_total,
			type="Fees Invoice",
			code=10,
			allow_partial="FALSE",
			callback_url="https://"
			+ get_host_name()
			+ "/api/method/csf_tz.bank_api.receive_callback?token="
			+ doc.callback_token,
			token=message["token"],
		)
		return response
	else:
		frappe.response["status"] = 0
		frappe.response["description"] = "Not Exist"


def cancel_invoice(doc, method):
	send_fee_details_to_bank = frappe.get_value("Company", doc.company, "send_fee_details_to_bank") or 0
	if not send_fee_details_to_bank:
		return
	data = {
		"reference": str(doc.bank_reference),
	}
	message = send_nmb("invoice_cancel", data, doc.company)
	frappe.msgprint(str(message))


def reconciliation(doc=None, method=None):
	companys = frappe.get_all("Company")
	for company in companys:
		if not frappe.get_value("Company", company["name"], "nmb_username"):
			continue
		data = {"reconcile_date": datetime.today().strftime("%d-%m-%Y")}
		frappe.msgprint(str(data))
		message = send_nmb("reconcilliation", data, company["name"])
		if message["status"] == 1 and len(message["transactions"]) > 0:
			for i in message["transactions"]:
				if (
					len(
						frappe.get_all(
							"NMB Callback",
							filters=[
								["NMB Callback", "reference", "=", i.reference],
								["NMB Callback", "receipt", "=", i.receipt],
							],
							fields=["name"],
						)
					)
					== 1
				):
					doc_info = get_fee_info(message["reference"])
					if doc_info["name"]:
						message["fees_token"] = frappe.get_value(
							doc_info["doctype"], doc_info["name"], "callback_token"
						)
						message["doctype"] = "NMB Callback"
						nmb_doc = frappe.get_doc(message)
						enqueue(
							method=make_payment_entry,
							queue="short",
							timeout=10000,
							is_async=True,
							kwargs=nmb_doc,
						)


def get_fee_info(bank_reference):
	data = {"name": "", "doctype": ""}
	doc_list = frappe.get_all(
		"Fees",
		filters=[
			["Fees", "bank_reference", "=", bank_reference],
			["Fees", "docstatus", "=", 1],
		],
		fields=["name", "company"],
	)
	if len(doc_list):
		data["name"] = doc_list[0]["name"]
		data["doctype"] = "Fees"
		data["company"] = doc_list[0]["company"]
		return data
	else:
		doc_list = frappe.get_all(
			"Student Applicant Fees",
			filters=[
				["Student Applicant Fees", "bank_reference", "=", bank_reference],
				["Student Applicant Fees", "docstatus", "=", 1],
			],
			fields=["name", "company"],
		)
		if len(doc_list):
			data["name"] = doc_list[0]["name"]
			data["doctype"] = "Student Applicant Fees"
			data["company"] = doc_list[0]["company"]
		return data


def get_fees_default_accounts(company):
	data = {"bank": "", "income": "", "currency": ""}
	data["currency"] = frappe.get_value("Company", company, "default_currency") or ""
	data["bank"] = frappe.get_value("Company", company, "fee_bank_account") or ""
	if not data["bank"]:
		data["bank"] = frappe.get_value("Company", company, "default_bank_account") or ""
	data["income"] = frappe.get_value("Company", company, "student_applicant_fees_revenue_account") or ""
	if not data["income"]:
		data["bank"] = frappe.get_value("Company", company, "default_income_account") or ""
	if not data["bank"]:
		frappe.throw(_(f"Please set Fee Bank Account in Company {company}"))
	if not data["income"]:
		frappe.throw(_(f"Please set Student Applicant Fees Revenue Account in Company {company}"))
	return data


@frappe.whitelist()
def make_payment_entry_from_call(docname):
	frappe.only_for("System Manager")
	nmb_doc = frappe.get_doc("NMB Callback", docname)
	nmb_doc.check_permission("write")
	make_payment_entry(method="frontend", kwargs=nmb_doc)


@frappe.whitelist()
def url_fix(url: str, charset: str = "utf-8") -> str:
	"""Fixes the URL by encoding the non-ASCII characters.

	Args:
	    url (str): The URL to fix.
	    charset (str, optional): The charset to use. Defaults to "utf-8".

	Examples:
	    >>> url_fix("http://example.com/äöüß")
	    'http://example.com/%C3%A4%C3%B6%C3%BC%C3%9F'

	    >>> url_fix("http://example.com/漢字")
	    'http://example.com/%E6%BC%A2%E5%AD%97'

	    >>> url_fix("http://example.com/|pipe")
	    'http://example.com/%7Cpipe'

	    >>> url_fix("http://example.com/page#fragment with space")
	    'http://example.com/page%23fragment%20with%20space'

	    >>> url_fix("http://example.com/{curly})
	    'http://example.com/%7Bcurly%7D'

	    >>> url_fix("http://example.com/[square])
	    'http://example.com/%5Bsquare%5D'

	"""
	s = url.replace("\\", "/")

	if s.startswith("file://") and s[7:8].isalpha() and s[8:10] in (":/", "|/"):
		s = f"file:///{s[7:]}"

	url = urlparse(s)
	path = quote(url.path, safe="/%+$!*'(),")
	qs = quote(url.query, safe=":&%=+$!*'(),")
	anchor = quote(url.fragment, safe=":&%=+$!*'(),")
	# urlunparse order is (scheme, netloc, path, params, query, fragment); the query must stay
	# in the query slot or "?token=..." turns into ";token=..." and the callback token is lost
	return urlunparse((url.scheme, url.netloc, path, url.params, qs, anchor))
