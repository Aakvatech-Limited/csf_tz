"""Allocate capitalizable customs taxes to the corresponding receipt products."""

from collections import defaultdict
from decimal import ROUND_HALF_UP, Decimal


def decimal(value):
	return Decimal(str(value or 0))


def split_amount(amount, weights, precision):
	"""Allocate an amount proportionately, retaining the exact rounded total."""
	unit = Decimal(1).scaleb(-precision)
	amount = decimal(amount).quantize(unit, rounding=ROUND_HALF_UP)
	weights = [decimal(w) for w in weights]
	if amount < 0 or any(w < 0 for w in weights) or not sum(weights):
		raise ValueError("Invalid customs cost allocation basis.")
	remaining = amount
	total_weight = sum(weights)
	shares = []
	for weight in weights:
		share = min(remaining, (amount * weight / total_weight).quantize(unit, rounding=ROUND_HALF_UP))
		shares.append(share)
		remaining -= share
	# Assign residual rounding to the largest eligible basis.
	shares[weights.index(max(weights))] += remaining
	return shares


def allocate_by_item(components, taxes, receipt_items, precision=2):
	"""Use customs-item tax totals, component assessed values and receipt amounts.

	Require a unique customs item for each ERP product, matching UOM and
	complete quantities. Partial shipments and ambiguous mappings need an
	explicit component-to-receipt allocation workflow rather than guessing.
	"""
	products = {}
	component_groups = defaultdict(list)
	for row in components:
		key = row["item_code"]
		if not key or not row["uom"] or decimal(row["assessed_qty"]) <= 0:
			raise ValueError("Each assessed component needs a product, UOM and positive assessed quantity.")
		if key not in products:
			products[key] = [row["customs_item_number"], row["uom"], Decimal(0)]
		product = products[key]
		if product[:2] != [row["customs_item_number"], row["uom"]]:
			raise ValueError("A product spans multiple customs items or UOMs; explicit mapping is required.")
		product[2] += decimal(row["assessed_qty"])
		component_groups[row["customs_item_number"]].append(row)

	receipt_groups = defaultdict(list)
	for index, row in enumerate(receipt_items):
		key = row["item_code"]
		if key not in products or row["uom"] != products[key][1] or decimal(row["qty"]) <= 0:
			raise ValueError("Receipt product or UOM does not match the assessment.")
		receipt_groups[key].append(index)
	for key, (_, _, qty) in products.items():
		if sum(decimal(receipt_items[i]["qty"]) for i in receipt_groups[key]) != qty:
			raise ValueError("Receipt quantities must match the full assessed component quantities.")

	item_taxes = defaultdict(Decimal)
	unit = Decimal(1).scaleb(-precision)
	for row in taxes:
		amount = decimal(row["capitalizable_amount"])
		if amount < 0:
			raise ValueError("Negative capitalizable taxes are not supported.")
		item_taxes[row["customs_item_number"]] += amount
	product_costs = defaultdict(Decimal)
	for item, amount in item_taxes.items():
		if not amount:
			continue
		rows = component_groups.get(item, [])
		if not rows:
			raise ValueError("Capitalizable customs item has no mapped components.")
		shares = split_amount(amount, [r["assessed_invoice_price"] for r in rows], precision)
		for row, share in zip(rows, shares, strict=True):
			product_costs[row["item_code"]] += share

	result = [Decimal(0)] * len(receipt_items)
	for key, amount in product_costs.items():
		if not amount:
			continue
		indices = receipt_groups[key]
		shares = split_amount(amount, [receipt_items[i]["amount"] for i in indices], precision)
		for index, share in zip(indices, shares, strict=True):
			result[index] += share
	expected = sum(item_taxes.values()).quantize(unit, rounding=ROUND_HALF_UP)
	if sum(result) != expected:
		raise ValueError(
			"Customs item allocations do not match total capitalizable taxes at currency precision."
		)
	return result
