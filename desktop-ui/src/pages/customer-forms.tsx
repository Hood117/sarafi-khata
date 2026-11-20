import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { listen } from "@tauri-apps/api/event";

import {
  createCustomer,
  enrollFingerprint,
  getPreviousCustomer,
  listCurrenciesPage,
  updateCustomer,
  type CurrencyListItem,
  type CustomerDetail,
  type FingerprintEnrollProgress,
} from "@desktop/api";
import { ModalFormActions } from "@desktop/components/modal-form-actions";
import { notifyCustomerCreated, notifyDeskDataChanged } from "@desktop/lib/desk-events";
import { CustomerPhotoField } from "@desktop/components/customer-photo-field";
import {
  FingerprintScanStage,
  type FingerprintScanStatus,
} from "@desktop/components/fingerprint-scan-stage";
import { useAuth } from "@desktop/auth";
import { useAutoDescription } from "@desktop/auto-description";
import { useT } from "@desktop/i18n";
import {
  endSubmit,
  errorMessage,
  tryBeginSubmit,
} from "@desktop/lib/datetime";
import { pickDefaultCurrency } from "@desktop/lib/default-currency";
import {
  pauseFingerprintIdentify,
  resumeFingerprintIdentify,
} from "@desktop/lib/fingerprint-identify-gate";
import {
  isUnmatchedFingerprint,
  notifyWrongFingerprint,
  playFingerprintSound,
} from "@desktop/lib/fingerprint-sounds";
import {
  focusFirstIncompleteDeskField,
  handleDeskFormKeyDown,
} from "@desktop/lib/form-keyboard";
import { validatePhone } from "@desktop/lib/validation/phone";
import { normalizeAmountInput } from "@desktop/lib/western-digits";
import {
  emptyOpeningLine,
  OpeningKataFields,
  type OpeningLine,
} from "@desktop/ui/opening-kata-fields";
import { Modal } from "@desktop/ui/modal";
import { PhoneInput } from "@desktop/ui/phone-input";
import { ModalErrorBanner } from "@desktop/ui/modal-error-banner";

function mapOpeningKata(lines: OpeningLine[], fallbackDescription: string) {
  return lines
    .filter((l) => normalizeAmountInput(l.amount).trim())
    .map((l) => ({
      transactionId: l.transactionId ?? null,
      currencyCode: l.currencyCode,
      amount: normalizeAmountInput(l.amount).trim(),
      direction: l.direction,
      description: l.description.trim() || fallbackDescription.trim() || null,
      notes: l.notes.trim() || null,
      valueDate: l.valueDate.trim() || null,
    }));
}

function mapApiOpeningToLine(
  line: NonNullable<CustomerDetail["openingKata"]>[number],
  defaultDescription: string,
): OpeningLine {
  return {
    transactionId: line.transactionId,
    currencyCode: line.currencyCode,
    amount: line.amount,
    direction: line.direction === "TAKE" ? "TAKE" : "GIVE",
    description: line.description || defaultDescription,
    notes: line.notes ?? "",
    valueDate: line.valueDate,
  };
}

type CustomerFormFieldsProps = {
  fullName: string;
  fatherName: string;
  phone: string;
  address: string;
  nationalId: string;
  notes: string;
  customerType: "PERMANENT" | "TEMPORARY";
  photo: string | null;
  disabled?: boolean;
  nameAutoFocus?: boolean;
  nameFocusKey?: number;
  showNotes?: boolean;
  showPhoto?: boolean;
  onChange: (
    field:
      | "fullName"
      | "fatherName"
      | "phone"
      | "address"
      | "nationalId"
      | "notes"
      | "customerType",
    value: string,
  ) => void;
  onPhotoChange: (photo: string | null) => void;
};

function CustomerFormFields({
  fullName,
  fatherName,
  phone,
  address,
  nationalId,
  notes,
  customerType,
  photo,
  disabled,
  nameAutoFocus,
  nameFocusKey = 0,
  showNotes = true,
  showPhoto = true,
  onChange,
  onPhotoChange,
}: CustomerFormFieldsProps) {
  const t = useT();
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!nameAutoFocus || disabled) return;
    const id = window.setTimeout(() => nameRef.current?.focus(), 30);
    return () => window.clearTimeout(id);
  }, [nameAutoFocus, nameFocusKey, disabled]);

  return (
    <div className="customer-form-grid">
      <label>
        {t.common.fullName} *
        <input
          ref={nameRef}
          required
          autoFocus={nameAutoFocus}
          value={fullName}
          disabled={disabled}
          onChange={(e) => onChange("fullName", e.target.value)}
        />
      </label>
      <label>
        {t.customers.fatherName}
        <input
          value={fatherName}
          disabled={disabled}
          onChange={(e) => onChange("fatherName", e.target.value)}
        />
      </label>
      <label>
        {t.common.phone}
        <PhoneInput
          value={phone}
          disabled={disabled}
          onValueChange={(value) => onChange("phone", value)}
        />
      </label>
      <label className="customer-form-span">
        {t.common.address}
        <input
          value={address}
          disabled={disabled}
          onChange={(e) => onChange("address", e.target.value)}
        />
      </label>
      <label>
        {t.customers.customerType} *
        <select
          value={customerType}
          disabled={disabled}
          onChange={(e) => onChange("customerType", e.target.value)}
        >
          <option value="PERMANENT">{t.customers.permanent}</option>
          <option value="TEMPORARY">{t.customers.temporary}</option>
        </select>
      </label>
      <label>
        {t.common.nationalId}
        <input
          value={nationalId}
          disabled={disabled}
          onChange={(e) => onChange("nationalId", e.target.value)}
        />
      </label>
      {showNotes ? (
        <label className="customer-form-span">
          {t.common.notes}
          <textarea
            rows={2}
            value={notes}
            disabled={disabled}
            onChange={(e) => onChange("notes", e.target.value)}
          />
        </label>
      ) : null}
      {showPhoto ? (
        <CustomerPhotoField value={photo} disabled={disabled} onChange={onPhotoChange} />
      ) : null}
    </div>
  );
}

function useCurrenciesAndOpening(
  defaultDescription: string,
  initialLines?: OpeningLine[] | null,
) {
  const [currencies, setCurrencies] = useState<CurrencyListItem[]>([]);
  const [openingLines, setOpeningLines] = useState<OpeningLine[]>(() =>
    initialLines?.length
      ? initialLines
      : [emptyOpeningLine("AFN", defaultDescription)],
  );

  useEffect(() => {
    void listCurrenciesPage({ activeOnly: true, pageSize: 100 })
      .then((page) => {
        setCurrencies(page.items);
        setOpeningLines((prev) => {
          if (prev.some((line) => line.amount.trim() || line.transactionId)) {
            return prev;
          }
          if (initialLines?.length) {
            return initialLines;
          }
          return [emptyOpeningLine(pickDefaultCurrency(page.items), defaultDescription)];
        });
      })
      .catch(() => undefined);
  }, [defaultDescription, initialLines]);

  function updateLine(index: number, patch: Partial<OpeningLine>) {
    setOpeningLines((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  const defaultCcy = pickDefaultCurrency(currencies);

  return {
    currencies,
    setCurrencies,
    openingLines,
    setOpeningLines,
    updateLine,
    defaultCcy,
  };
}

export function CustomerCreateForm({
  open,
  onClose,
  onCreated,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (customer: CustomerDetail) => void;
  /** Called after an update of an existing customer (Previous → edit). */
  onSaved?: (customer: CustomerDetail) => void;
}) {
  const { session } = useAuth();
  const t = useT();
  const { autoDescriptionEnabled } = useAutoDescription();
  const openingDefaultDesc = autoDescriptionEnabled
    ? t.openingKata.defaultDescription
    : "";
  const [editing, setEditing] = useState<CustomerDetail | null>(null);
  const [fullName, setFullName] = useState("");
  const [fatherName, setFatherName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [nationalId, setNationalId] = useState("");
  const [notes, setNotes] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [customerType, setCustomerType] = useState<"PERMANENT" | "TEMPORARY">(
    "PERMANENT",
  );
  const [busy, setBusy] = useState(false);
  const submittingRef = useRef(false);
  const formRootRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [nameFocusKey, setNameFocusKey] = useState(0);
  /** After a successful create, optional fingerprint enroll before closing/resetting. */
  const [awaitingEnroll, setAwaitingEnroll] = useState<CustomerDetail | null>(null);
  const [saveAndNewAfterEnroll, setSaveAndNewAfterEnroll] = useState(false);
  const {
    currencies,
    setCurrencies,
    openingLines,
    setOpeningLines,
    updateLine,
    defaultCcy,
  } = useCurrenciesAndOpening(openingDefaultDesc);

  function resetBlank() {
    setEditing(null);
    setFullName("");
    setFatherName("");
    setPhone("");
    setAddress("");
    setNationalId("");
    setNotes("");
    setPhoto(null);
    setCustomerType("PERMANENT");
    setOpeningLines([emptyOpeningLine(defaultCcy, openingDefaultDesc)]);
    setError(null);
    setAwaitingEnroll(null);
    setSaveAndNewAfterEnroll(false);
    setNameFocusKey((k) => k + 1);
  }

  function applyCustomer(customer: CustomerDetail) {
    setEditing(customer);
    setFullName(customer.fullName);
    setFatherName(customer.fatherName ?? "");
    setPhone(customer.phone ?? "");
    setAddress(customer.address ?? "");
    setNationalId(customer.nationalId ?? "");
    setNotes(customer.notes ?? "");
    setPhoto(customer.photo ?? null);
    setCustomerType(
      customer.customerType?.toUpperCase() === "TEMPORARY"
        ? "TEMPORARY"
        : "PERMANENT",
    );
    if (customer.openingKata.length > 0) {
      setOpeningLines(
        customer.openingKata.map((line) =>
          mapApiOpeningToLine(line, openingDefaultDesc),
        ),
      );
    } else {
      setOpeningLines([
        emptyOpeningLine(defaultCcy, openingDefaultDesc),
      ]);
    }
    setError(null);
  }

  function onChange(
    field:
      | "fullName"
      | "fatherName"
      | "phone"
      | "address"
      | "nationalId"
      | "notes"
      | "customerType",
    value: string,
  ) {
    if (field === "customerType") {
      setCustomerType(value === "TEMPORARY" ? "TEMPORARY" : "PERMANENT");
      return;
    }
    ({
      fullName: setFullName,
      fatherName: setFatherName,
      phone: setPhone,
      address: setAddress,
      nationalId: setNationalId,
      notes: setNotes,
    })[field](value);
  }

  async function persist(): Promise<CustomerDetail | null> {
    if (!session) return null;
    if (!fullName.trim()) {
      setError(`${t.common.fullName} *`);
      queueMicrotask(() => {
        if (formRootRef.current) focusFirstIncompleteDeskField(formRootRef.current);
      });
      return null;
    }
    const phoneResult = validatePhone(phone, { required: false });
    if (!phoneResult.ok) {
      setError(t.common.invalidPhone);
      return null;
    }
    if (!tryBeginSubmit(submittingRef)) return null;
    setBusy(true);
    setError(null);
    try {
      const openingKata = mapOpeningKata(
        openingLines,
        t.openingKata.defaultDescription,
      );
      const phoneValue = phoneResult.value ?? "";
      if (editing) {
        const updated = await updateCustomer({
          id: editing.id,
          fullName: fullName.trim(),
          fatherName: fatherName.trim() || null,
          phone: phoneValue,
          address: address.trim() || null,
          nationalId: nationalId.trim() || null,
          notes: notes.trim() || null,
          customerType,
          actorUserId: session.userId,
          openingKata,
          photo: photo ?? "",
        });
        notifyDeskDataChanged();
        setEditing(updated);
        onSaved?.(updated);
        onCreated(updated);
        return updated;
      }
      const created = await createCustomer({
        fullName: fullName.trim(),
        fatherName: fatherName.trim() || null,
        phone: phoneValue,
        address: address.trim() || null,
        nationalId: nationalId.trim() || null,
        notes: notes.trim() || null,
        customerType,
        openingKata: openingKata.length ? openingKata : null,
        actorUserId: session.userId,
        photo,
      });
      notifyCustomerCreated(created.id);
      if (openingKata.length) notifyDeskDataChanged();
      onCreated(created);
      return created;
    } catch (err: unknown) {
      setError(errorMessage(err, t.errors.openingKataSave));
      return null;
    } finally {
      endSubmit(submittingRef);
      setBusy(false);
    }
  }

  async function handleSave() {
    if (awaitingEnroll) return;
    const wasCreating = !editing;
    const saved = await persist();
    if (!saved) return;
    if (wasCreating) {
      setEditing(saved);
      setAwaitingEnroll(saved);
      setSaveAndNewAfterEnroll(false);
      return;
    }
    onSaved?.(saved);
    resetBlank();
    onClose();
  }

  async function handleSaveAndNew() {
    if (awaitingEnroll) return;
    const wasCreating = !editing;
    const saved = await persist();
    if (!saved) return;
    if (wasCreating) {
      setEditing(saved);
      setAwaitingEnroll(saved);
      setSaveAndNewAfterEnroll(true);
      return;
    }
    resetBlank();
  }

  function finishAfterEnroll() {
    if (saveAndNewAfterEnroll) {
      resetBlank();
      return;
    }
    if (awaitingEnroll) onSaved?.(awaitingEnroll);
    resetBlank();
    onClose();
  }

  function softClose() {
    setError(null);
    onClose();
  }

  function hardCancel() {
    resetBlank();
    onClose();
  }

  async function handlePrevious() {
    setBusy(true);
    setError(null);
    try {
      const prev = await getPreviousCustomer(editing?.id ?? null);
      if (!prev) {
        setError(t.desk.noPreviousRecord);
        return;
      }
      applyCustomer(prev);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const formLocked = Boolean(awaitingEnroll) || busy;
  const modalTitle = editing
    ? `${t.customers.edit}${editing.fullName ? ` — ${editing.fullName}` : ""}`
    : t.customers.add;

  if (!open) return null;

  return (
    <Modal title={modalTitle} size="xl" onClose={softClose}>
      <div
        ref={formRootRef}
        className="stack customer-desk-form customer-desk-form--create"
        data-desk-form
        onKeyDown={(e) =>
          handleDeskFormKeyDown(e, {
            busy: formLocked,
            onSubmit: () => {
              if (awaitingEnroll) finishAfterEnroll();
              else void handleSave();
            },
          })
        }
      >
        <div className="customer-desk-scroll customer-create-layout">
          <div className="customer-create-main">
            {editing ? (
              <p className="muted customer-create-edit-banner" style={{ margin: 0 }}>
                {awaitingEnroll ? t.customers.saveCustomer : t.customers.edit}:{" "}
                {editing.fullName}
                {editing.code ? ` · ${editing.code}` : ""}
              </p>
            ) : null}
            <section className="customer-create-section customer-create-section--identity">
              <header className="customer-create-section-head">
                <h3 className="customer-create-section-title">{t.customers.add}</h3>
              </header>
              <CustomerFormFields
                fullName={fullName}
                fatherName={fatherName}
                phone={phone}
                address={address}
                nationalId={nationalId}
                notes={notes}
                customerType={customerType}
                photo={photo}
                disabled={formLocked}
                nameAutoFocus={!editing && !awaitingEnroll}
                nameFocusKey={nameFocusKey}
                showNotes={false}
                showPhoto={false}
                onChange={onChange}
                onPhotoChange={setPhoto}
              />
            </section>
            <section className="customer-create-section customer-create-section--opening">
              <OpeningKataFields
                currencies={currencies}
                lines={openingLines}
                onChange={updateLine}
                onCurrenciesChange={setCurrencies}
                onAdd={() =>
                  setOpeningLines((rows) => [
                    ...rows,
                    emptyOpeningLine(defaultCcy, openingDefaultDesc),
                  ])
                }
                onRemove={(index) =>
                  setOpeningLines((rows) => rows.filter((_, i) => i !== index))
                }
                showLineNotes={false}
              />
            </section>
          </div>
          <aside className="customer-create-aside">
            <section className="customer-create-section customer-create-section--photo">
              <header className="customer-create-section-head">
                <span className="customer-create-section-kicker">{t.customers.photo}</span>
                <h3 className="customer-create-section-title">{t.customers.photoOptional}</h3>
              </header>
              <CustomerPhotoField
                value={photo}
                disabled={formLocked}
                onChange={setPhoto}
              />
            </section>
            <CustomerFingerprintEnrollBlock
              customerId={awaitingEnroll?.id ?? ""}
              hint={awaitingEnroll ? t.customers.enrollAfterCreateHint : ""}
              ensureCustomerId={async () => {
                if (awaitingEnroll?.id) return awaitingEnroll.id;
                const wasCreating = !editing;
                const saved = await persist();
                if (!saved) return null;
                if (wasCreating) {
                  setEditing(saved);
                  setAwaitingEnroll(saved);
                  setSaveAndNewAfterEnroll(false);
                }
                return saved.id;
              }}
              onBusyChange={setBusy}
            />
          </aside>
        </div>
        {awaitingEnroll ? (
          <div className="customer-desk-footer">
            <div className="modal-actions">
              <button
                type="button"
                className="btn primary"
                data-desk-action="save"
                disabled={busy}
                onClick={() => finishAfterEnroll()}
              >
                {t.customers.enrollDone}
              </button>
            </div>
          </div>
        ) : (
          <ModalFormActions
            inline
            busy={busy}
            error={error}
            previousLabel={t.common.previous}
            saveLabel={busy ? t.common.saving : t.common.save}
            saveAndNewLabel={t.hawala.saveAndNew}
            cancelLabel={t.common.cancel}
            onPrevious={() => void handlePrevious()}
            onSave={() => void handleSave()}
            onSaveAndNew={() => void handleSaveAndNew()}
            onCancel={hardCancel}
          />
        )}
      </div>
    </Modal>
  );
}

type EnrollUiPhase =
  | "ready"
  | "scan1"
  | "captured1"
  | "remove1"
  | "scan2"
  | "captured2"
  | "remove2"
  | "scan3"
  | "captured3"
  | "success"
  | "failure";

function enrollPhaseFromProgress(ev: FingerprintEnrollProgress): EnrollUiPhase | null {
  const scan = Number(ev.scan);
  if (ev.phase === "scan") {
    if (scan === 1) return "scan1";
    if (scan === 2) return "scan2";
    if (scan === 3) return "scan3";
  }
  if (ev.phase === "captured") {
    if (scan === 1) return "captured1";
    if (scan === 2) return "captured2";
    if (scan === 3) return "captured3";
  }
  if (ev.phase === "remove") {
    if (scan === 1) return "remove1";
    if (scan === 2) return "remove2";
  }
  return null;
}

function enrollDoneCount(phase: EnrollUiPhase): number {
  switch (phase) {
    case "captured1":
    case "remove1":
    case "scan2":
      return 1;
    case "captured2":
    case "remove2":
    case "scan3":
      return 2;
    case "captured3":
    case "success":
      return 3;
    default:
      return 0;
  }
}

function enrollScanState(
  phase: EnrollUiPhase,
  scan: 1 | 2 | 3,
): "idle" | "active" | "lift" | "done" {
  if (phase === "failure" || phase === "ready") return "idle";

  const doneCount = enrollDoneCount(phase);
  if (scan <= doneCount) return "done";
  if (phase === "scan1" && scan === 1) return "active";
  if (phase === "scan2" && scan === 2) return "active";
  if (phase === "scan3" && scan === 3) return "active";
  // After a successful press: ask to lift, next circle waits.
  if (phase === "remove1" && scan === 2) return "lift";
  if (phase === "remove2" && scan === 3) return "lift";
  return "idle";
}

function enrollStageStatus(
  phase: EnrollUiPhase,
  busy: boolean,
): FingerprintScanStatus {
  if (phase === "failure") return "error";
  if (phase === "success" || phase === "captured3") return "success";
  if (
    phase === "captured1" ||
    phase === "captured2" ||
    phase === "remove1" ||
    phase === "remove2"
  ) {
    return "lift";
  }
  if (busy || phase === "scan1" || phase === "scan2" || phase === "scan3") {
    return "scanning";
  }
  return "idle";
}

/** Shared enroll UI for create and edit flows. */
function CustomerFingerprintEnrollBlock({
  customerId,
  disabled,
  hint,
  ensureCustomerId,
  onBusyChange,
}: {
  customerId: string;
  disabled?: boolean;
  hint?: string;
  /** Create flow: save the customer first, then return its id for enroll. */
  ensureCustomerId?: () => Promise<string | null>;
  onBusyChange?: (busy: boolean) => void;
}) {
  const t = useT();
  const [enrollPhase, setEnrollPhase] = useState<EnrollUiPhase>("ready");
  const [enrollBusy, setEnrollBusy] = useState(false);
  const [enrollMessage, setEnrollMessage] = useState<string | null>(null);
  const canEnroll = !disabled && (Boolean(customerId.trim()) || Boolean(ensureCustomerId));

  async function handleEnrollFingerprint() {
    if (!canEnroll || enrollBusy) return;
    setEnrollBusy(true);
    onBusyChange?.(true);
    pauseFingerprintIdentify();
    setEnrollMessage(null);
    setEnrollPhase("ready");

    let unlisten: (() => void) | undefined;
    try {
      // Listen before any device work so each capture paints before the next press.
      unlisten = await listen<FingerprintEnrollProgress>(
        "fingerprint-enroll-progress",
        (event) => {
          const next = enrollPhaseFromProgress(event.payload);
          if (!next) return;
          if (
            next === "captured1" ||
            next === "captured2" ||
            next === "captured3"
          ) {
            playFingerprintSound("register");
          }
          // Force paint so step 1/2/3 flip to ✓ as each finger is accepted.
          flushSync(() => setEnrollPhase(next));
        },
      );

      let id = customerId.trim();
      if (!id && ensureCustomerId) {
        const ensured = await ensureCustomerId();
        if (!ensured) {
          setEnrollPhase("ready");
          return;
        }
        id = ensured;
      }
      if (!id) {
        setEnrollPhase("failure");
        setEnrollMessage(t.customers.enrollFailure);
        return;
      }

      flushSync(() => setEnrollPhase("scan1"));
      const result = await enrollFingerprint(id);
      if (result.ok) {
        // Register tone already played on each accepted press.
        flushSync(() => {
          setEnrollPhase("success");
          setEnrollMessage(result.message || t.customers.enrollSuccess);
        });
      } else {
        const message = result.message || t.customers.enrollFailure;
        if (isUnmatchedFingerprint(message)) notifyWrongFingerprint();
        setEnrollPhase("failure");
        setEnrollMessage(message);
      }
    } catch (err: unknown) {
      const message = errorMessage(err, t.customers.enrollFailure);
      if (isUnmatchedFingerprint(message)) notifyWrongFingerprint();
      setEnrollPhase("failure");
      setEnrollMessage(message);
    } finally {
      unlisten?.();
      resumeFingerprintIdentify();
      setEnrollBusy(false);
      onBusyChange?.(false);
    }
  }

  const statusLine =
    enrollPhase === "success" || enrollPhase === "captured3"
      ? enrollMessage ?? t.customers.enrollSuccess
      : enrollPhase === "failure"
        ? enrollMessage ?? t.customers.enrollFailure
        : enrollPhase === "scan1" ||
            enrollPhase === "scan2" ||
            enrollPhase === "scan3"
          ? t.customers.enrollScanShort
          : enrollPhase === "captured1" ||
              enrollPhase === "captured2" ||
              enrollPhase === "remove1" ||
              enrollPhase === "remove2"
            ? t.customers.enrollLiftShort
            : hint ?? t.customers.enrollFingerprintHint;

  return (
    <section
      className={[
        "fp-enroll-panel",
        enrollPhase === "success" ? "fp-enroll-panel--ok" : "",
        enrollPhase === "failure" ? "fp-enroll-panel--fail" : "",
        enrollBusy ? "fp-enroll-panel--busy" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={t.customers.enrollTitle}
    >
      <div className="fp-enroll-head">
        <div>
          <h3 className="fp-enroll-title">{t.customers.enrollTitle}</h3>
          {statusLine ? <p className="fp-enroll-hint muted">{statusLine}</p> : null}
        </div>
        <button
          type="button"
          className="btn primary fp-enroll-cta"
          disabled={!canEnroll || enrollBusy}
          onClick={() => void handleEnrollFingerprint()}
        >
          {enrollBusy ? t.customers.enrollBusy : t.customers.enrollFingerprint}
        </button>
      </div>

      <FingerprintScanStage
        status={enrollStageStatus(enrollPhase, enrollBusy)}
        size="compact"
      />

      <div className="fp-enroll-progress" aria-live="polite">
        {([1, 2, 3] as const).map((scan) => {
          const state = enrollScanState(enrollPhase, scan);
          return (
            <span
              key={scan}
              className={`fp-enroll-dot fp-enroll-dot--${state}`}
              title={`${t.customers.enrollReady} ${scan}`}
            />
          );
        })}
      </div>

      {enrollPhase === "failure" ? (
        <ModalErrorBanner message={enrollMessage ?? t.customers.enrollFailure} />
      ) : null}
    </section>
  );
}

export function CustomerEditForm({
  customer,
  onCancel,
  onSaved,
}: {
  customer: CustomerDetail;
  onCancel: () => void;
  onSaved: (customer: CustomerDetail) => void;
}) {
  const { session } = useAuth();
  const t = useT();
  const { autoDescriptionEnabled } = useAutoDescription();
  const openingDefaultDesc = autoDescriptionEnabled
    ? t.openingKata.defaultDescription
    : "";
  const initialOpeningLines = useMemo(
    () =>
      customer.openingKata.length > 0
        ? customer.openingKata.map((line) =>
            mapApiOpeningToLine(line, openingDefaultDesc),
          )
        : null,
    [customer.openingKata, openingDefaultDesc],
  );
  const [fullName, setFullName] = useState(customer.fullName);
  const [fatherName, setFatherName] = useState(customer.fatherName ?? "");
  const [phone, setPhone] = useState(customer.phone ?? "");
  const [address, setAddress] = useState(customer.address ?? "");
  const [nationalId, setNationalId] = useState(customer.nationalId ?? "");
  const [notes, setNotes] = useState(customer.notes ?? "");
  const [photo, setPhoto] = useState<string | null>(customer.photo ?? null);
  const [customerType, setCustomerType] = useState<"PERMANENT" | "TEMPORARY">(
    customer.customerType?.toUpperCase() === "TEMPORARY" ? "TEMPORARY" : "PERMANENT",
  );
  const [busy, setBusy] = useState(false);
  const submittingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [enrollBusy, setEnrollBusy] = useState(false);
  const {
    currencies,
    setCurrencies,
    openingLines,
    setOpeningLines,
    updateLine,
    defaultCcy,
  } = useCurrenciesAndOpening(openingDefaultDesc, initialOpeningLines);

  useEffect(() => {
    setFullName(customer.fullName);
    setFatherName(customer.fatherName ?? "");
    setPhone(customer.phone ?? "");
    setAddress(customer.address ?? "");
    setNationalId(customer.nationalId ?? "");
    setNotes(customer.notes ?? "");
    setPhoto(customer.photo ?? null);
    setCustomerType(
      customer.customerType?.toUpperCase() === "TEMPORARY"
        ? "TEMPORARY"
        : "PERMANENT",
    );
    if (customer.openingKata.length > 0) {
      setOpeningLines(
        customer.openingKata.map((line) =>
          mapApiOpeningToLine(line, openingDefaultDesc),
        ),
      );
    } else {
      setOpeningLines([
        emptyOpeningLine(defaultCcy, openingDefaultDesc),
      ]);
    }
  }, [customer, defaultCcy, setOpeningLines, openingDefaultDesc]);

  function onChange(
    field:
      | "fullName"
      | "fatherName"
      | "phone"
      | "address"
      | "nationalId"
      | "notes"
      | "customerType",
    value: string,
  ) {
    if (field === "customerType") {
      setCustomerType(value === "TEMPORARY" ? "TEMPORARY" : "PERMANENT");
      return;
    }
    ({
      fullName: setFullName,
      phone: setPhone,
      fatherName: setFatherName,
      address: setAddress,
      nationalId: setNationalId,
      notes: setNotes,
    })[field](value);
  }

  async function saveCustomer() {
    if (!session || customer.isArchived) return;
    if (!fullName.trim()) {
      setError(`${t.common.fullName} *`);
      return;
    }
    const phoneResult = validatePhone(phone, { required: false });
    if (!phoneResult.ok) {
      setError(t.common.invalidPhone);
      return;
    }
    if (!tryBeginSubmit(submittingRef)) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await updateCustomer({
        id: customer.id,
        fullName: fullName.trim(),
        fatherName: fatherName.trim() || null,
        phone: phoneResult.value ?? "",
        address: address.trim() || null,
        nationalId: nationalId.trim() || null,
        notes: notes.trim() || null,
        customerType,
        actorUserId: session.userId,
        openingKata: mapOpeningKata(
          openingLines,
          t.openingKata.defaultDescription,
        ),
        photo: photo ?? "",
      });
      onSaved(updated);
    } catch (err: unknown) {
      setError(errorMessage(err, t.errors.openingKataSave));
    } finally {
      endSubmit(submittingRef);
      setBusy(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    await saveCustomer();
  }

  const formLocked = customer.isArchived || enrollBusy || busy;

  return (
    <form
      className="stack customer-desk-form customer-desk-form--create"
      data-desk-form
      onSubmit={(e) => void handleSubmit(e)}
      onKeyDown={(e) =>
        handleDeskFormKeyDown(e, {
          busy: formLocked,
          onSubmit: () => {
            if (!customer.isArchived) void saveCustomer();
          },
        })
      }
    >
      <div className="customer-desk-scroll customer-create-layout">
        <div className="customer-create-main">
          {customer.isArchived ? (
            <p className="muted customer-create-edit-banner" style={{ margin: 0 }}>
              {t.customers.archivedEditHint}
            </p>
          ) : null}
          <section className="customer-create-section customer-create-section--identity">
            <header className="customer-create-section-head">
              <h3 className="customer-create-section-title">{t.customers.edit}</h3>
            </header>
            <CustomerFormFields
              fullName={fullName}
              fatherName={fatherName}
              phone={phone}
              address={address}
              nationalId={nationalId}
              notes={notes}
              customerType={customerType}
              photo={photo}
              disabled={formLocked}
              showNotes={false}
              showPhoto={false}
              onChange={onChange}
              onPhotoChange={setPhoto}
            />
          </section>
          {!customer.isArchived ? (
            <section className="customer-create-section customer-create-section--opening">
              <OpeningKataFields
                currencies={currencies}
                lines={openingLines}
                onChange={updateLine}
                onCurrenciesChange={setCurrencies}
                onAdd={() =>
                  setOpeningLines((rows) => [
                    ...rows,
                    emptyOpeningLine(defaultCcy, openingDefaultDesc),
                  ])
                }
                onRemove={(index) =>
                  setOpeningLines((rows) => rows.filter((_, i) => i !== index))
                }
                showLineNotes={false}
              />
            </section>
          ) : null}
        </div>
        <aside className="customer-create-aside">
          <section className="customer-create-section customer-create-section--photo">
            <header className="customer-create-section-head">
              <span className="customer-create-section-kicker">{t.customers.photo}</span>
              <h3 className="customer-create-section-title">{t.customers.photoOptional}</h3>
            </header>
            <CustomerPhotoField
              value={photo}
              disabled={formLocked}
              onChange={setPhoto}
            />
          </section>
          {!customer.isArchived ? (
            <CustomerFingerprintEnrollBlock
              customerId={customer.id}
              disabled={busy}
              hint={t.customers.enrollFingerprintHint}
              onBusyChange={setEnrollBusy}
            />
          ) : null}
        </aside>
      </div>
      <div className="customer-desk-footer">
        <ModalErrorBanner message={error} />
        <div className="modal-actions">
          <button
            type="button"
            className="secondary"
            onClick={onCancel}
            disabled={busy || enrollBusy}
          >
            {t.common.cancel}
          </button>
          {!customer.isArchived ? (
            <button
              type="submit"
              className="btn primary"
              data-desk-action="save"
              disabled={busy || enrollBusy}
            >
              {busy ? t.common.saving : t.common.saveChanges}
            </button>
          ) : null}
        </div>
      </div>
    </form>
  );
}
