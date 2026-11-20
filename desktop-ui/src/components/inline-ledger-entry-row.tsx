import { useEffect, useRef, useState } from "react";

import {
  customerAddMoney,
  customerTakeMoney,
  type CustomerBalanceRow,
} from "@desktop/api";
import { useAuth } from "@desktop/auth";
import { useAutoDescription } from "@desktop/auto-description";
import { notifyMovementSaved } from "@desktop/lib/desk-events";
import { useLocale, useT } from "@desktop/i18n";
import { localizedCurrencyName } from "@desktop/lib/currency-labels";
import { errorMessage, nowTime, todayIso } from "@desktop/lib/datetime";
import {
  buildDepositDescription,
  buildWithdrawDescription,
} from "@desktop/lib/movement-description";
import { newInternalRef } from "@desktop/lib/tx-ref";
import {
  normalizeAmountInput,
  parseSignedAmountNumber,
} from "@desktop/lib/western-digits";
import { AmountInput } from "@desktop/ui/amount-input";
import { CurrencyFlag } from "@desktop/ui/currency-flag";

type Side = "debit" | "credit";

type Props = {
  customerId: string;
  customerName: string;
  balances: CustomerBalanceRow[];
  currencyCode: string;
  onSaved: () => void;
  onCancel: () => void;
};

function toNumber(value: string): number {
  return Number(normalizeAmountInput(value));
}

export function InlineLedgerEntryRow({
  customerId,
  customerName,
  balances,
  currencyCode,
  onSaved,
  onCancel,
}: Props) {
  const t = useT();
  const { locale } = useLocale();
  const { session } = useAuth();
  const { autoDescriptionEnabled } = useAutoDescription();
  const rowRef = useRef<HTMLTableRowElement>(null);
  const creditRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);

  const [note, setNote] = useState("");
  const [noteDirty, setNoteDirty] = useState(false);
  const [side, setSide] = useState<Side>("credit");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(currencyCode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function autoNote(
    nextSide: Side,
    nextAmount: string,
    nextCurrency: string,
  ) {
    if (!(toNumber(nextAmount) > 0)) return "";
    const opts = {
      customerName,
      amount: normalizeAmountInput(nextAmount),
      currency: nextCurrency,
      cashAmount: null as string | null,
      cashCurrency: null as string | null,
      locale,
    };
    if (nextSide === "debit") return buildWithdrawDescription(t.desk, opts);
    const bal = balances.find(
      (b) => b.currencyCode.toUpperCase() === nextCurrency.toUpperCase(),
    );
    return buildDepositDescription(t.desk, {
      ...opts,
      isDebtRepayment: bal
        ? parseSignedAmountNumber(bal.balanceDisplay) < 0
        : false,
    });
  }

  useEffect(() => {
    rowRef.current?.scrollIntoView({ block: "nearest" });
    creditRef.current?.focus();
  }, []);

  useEffect(() => {
    const next = currencyCode.trim().toUpperCase();
    setCurrency(next);
    if (autoDescriptionEnabled && !noteDirty) {
      setNote(autoNote(side, amount, next));
    }
    setError(null);
    // Intentionally sync from the parent tab only; amount/side stay local.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tab-driven currency sync
  }, [currencyCode, autoDescriptionEnabled]);

  function typeAmount(nextSide: Side, value: string) {
    const cleaned = normalizeAmountInput(value);
    setSide(nextSide);
    setAmount(cleaned);
    if (autoDescriptionEnabled && !noteDirty) {
      setNote(autoNote(nextSide, cleaned, currency));
    }
    setError(null);
  }

  async function save() {
    if (!session || savingRef.current) return;
    const amountClean = normalizeAmountInput(amount);
    if (!(Number(amountClean) > 0)) {
      setError(t.desk.enterAmount);
      return;
    }
    if (!currency.trim()) {
      setError(t.common.currency);
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setError(null);
    const input = {
      customerId,
      currencyCode: currency.trim().toUpperCase(),
      amount: amountClean,
      valueDate: `${todayIso()} ${nowTime()}:00`,
      reference: newInternalRef(side === "credit" ? "DEP" : "WD"),
      description: note.trim() || autoNote(side, amountClean, currency) || undefined,
      paymentMethod: "Cash",
      createdById: session.userId,
    };
    try {
      if (side === "credit") await customerAddMoney(input);
      else await customerTakeMoney(input);
      notifyMovementSaved();
      onSaved();
    } catch (err: unknown) {
      setError(errorMessage(err, t.errors.genericTryAgain));
      savingRef.current = false;
      setSaving(false);
    }
  }

  function amountCell(cellSide: Side) {
    const active = side === cellSide && amount !== "";
    const label = cellSide === "credit" ? t.common.credit : t.common.debit;
    return (
      <td className={`col-amount col-${cellSide}`}>
        <AmountInput
          ref={cellSide === "credit" ? creditRef : undefined}
          className={`ledger-draft-amount ltr-text is-${cellSide}${active ? " is-active" : ""}`}
          placeholder={label}
          aria-label={label}
          value={side === cellSide ? amount : ""}
          onValueChange={(v) => typeAmount(cellSide, v)}
        />
      </td>
    );
  }

  return (
    <>
      <tr
        ref={rowRef}
        className="ledger-draft-row"
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
      >
        <td className="col-when muted ltr-text">{todayIso()}</td>
        <td className="col-description">
          <input
            value={note}
            placeholder={t.customers.ledgerNotesPlaceholder}
            onChange={(e) => {
              setNoteDirty(true);
              setNote(e.target.value);
            }}
          />
        </td>
        {amountCell("credit")}
        {amountCell("debit")}
        <td className="col-currency">
          <span className="ledger-currency-cell">
            <CurrencyFlag code={currency} size="sm" />
            {localizedCurrencyName(currency, locale, currency)}
          </span>
        </td>
        <td className="col-amount col-balance">
          <span className="ledger-draft-actions">
            <button
              type="button"
              className="ledger-draft-save"
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? t.common.saving : t.common.save}
            </button>
            <button
              type="button"
              className="ledger-draft-cancel"
              disabled={saving}
              title={t.common.cancel}
              aria-label={t.common.cancel}
              onClick={onCancel}
            >
              ✕
            </button>
          </span>
        </td>
      </tr>
      {error ? (
        <tr className="ledger-draft-row">
          <td colSpan={6} className="ledger-draft-error">
            {error}
          </td>
        </tr>
      ) : null}
    </>
  );
}
