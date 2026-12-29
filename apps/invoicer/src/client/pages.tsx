import { BusinessAvatar } from "@shared/BusinessAvatar";
import { Select } from "@shared/Select";
import {
  WalkthroughGuide,
  WalkthroughSettings,
  useWalkthrough,
} from "@shared/Walkthrough";
import { localeOptions, CurrencyPicker, PresetPicker } from "./pickers";
import { useEffect, useState } from "react";
import {
  Plus,
  Search,
  FileText,
  Users,
  Mail,
  MapPin,
  Pencil,
  Trash2,
  Star,
  Palette,
  Building2,
  Save,
  RotateCcw,
} from "lucide-react";
import { api, allPages, body } from "./api";
import { BrandingFields, Empty, Field, Modal, PartyFields } from "./components";
import {
  defaultBranding,
  emptyParty,
  type Branding,
  type Customer,
  type Party,
  type Preset,
  type SettingsRecord,
} from "../shared/model";
export type PageProps = {
  navigate: (path: string) => void;
  notify: (m: string, error?: boolean) => void;
};
function ReloadPage({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div className="panel">
      <Empty title="Couldn’t load this page" description={error}>
        <button className="button" onClick={retry}>
          <RotateCcw size={16} /> Retry
        </button>
      </Empty>
    </div>
  );
}
export function Customers({ notify }: PageProps) {
  const tour = useWalkthrough();
  const [loadError, setLoadError] = useState("");
  const [items, setItems] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Customer | "new" | null>(null);
  const [party, setParty] = useState<Party>(emptyParty);
  const [editingName, setEditingName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const refresh = () =>
    allPages<Customer>("/customers")
      .then(setItems)
      .catch((e) => setLoadError(e.message))
      .finally(() => setLoading(false));
  useEffect(() => {
    void refresh();
  }, []);
  if (loadError)
    return (
      <ReloadPage
        error={loadError}
        retry={() => {
          setLoadError("");
          setLoading(true);
          void refresh();
        }}
      />
    );
  const edit = (c: Customer | "new") => {
    setEditing(c);
    setEditingName(false);
    setParty(c === "new" ? { ...emptyParty } : c.party);
  };
  const showName = editingName || !party.name.trim();
  async function save() {
    if (!editing) return;
    setBusy(true);
    try {
      await api(`/customers${editing === "new" ? "" : `/${editing.id}`}`, {
        method: editing === "new" ? "POST" : "PUT",
        body: body({
          party,
          ...(editing !== "new" ? { revision: editing.revision } : {}),
        }),
      });
      if (editing === "new") tour.complete("customer");
      setEditing(null);
      await refresh();
      notify("Customer saved.");
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  const filtered = items.filter((c) =>
    `${c.party.name} ${c.party.email}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  return (
    <>
      <div className="page-heading">
        <h1>Customers</h1>
        <button
          className="button primary"
          data-walkthrough={editing ? undefined : "customer"}
          data-walkthrough-action="Open customer form"
          onClick={() => edit("new")}
        >
          <Plus size={16} /> Add customer
        </button>
      </div>
      <label className="search-field customer-search">
        <Search size={16} />
        <input
          type="search"
          placeholder="Name or email"
          aria-label="Search customers"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      {loading ? (
        <div className="loading-state" role="status">
          Loading customers…
        </div>
      ) : filtered.length ? (
        <ul className="panel customer-list">
          {filtered.map((c) => (
            <li className="customer-row" key={c.id}>
              <div className="customer-top">
                <BusinessAvatar name={c.party.name} />
                <div>
                  <h2>{c.party.name}</h2>
                  {c.party.taxId && (
                    <span className="muted">{c.party.taxId}</span>
                  )}
                </div>
              </div>
              <div className="customer-contact">
                {c.party.email && (
                  <p>
                    <Mail size={15} />
                    <span>{c.party.email}</span>
                  </p>
                )}
              </div>
              <div className="customer-contact">
                {c.party.address && (
                  <p>
                    <MapPin size={15} />
                    <span className="multiline">{c.party.address}</span>
                  </p>
                )}
              </div>
              <div className="customer-actions">
                <button
                  className="icon-button"
                  aria-label={`Edit ${c.party.name}`}
                  onClick={() => edit(c)}
                >
                  <Pencil size={16} />
                </button>
                <button
                  className="icon-button danger"
                  aria-label={`Remove customer ${c.party.name}`}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Remove this customer from the directory? Existing invoices will retain their details.",
                      )
                    )
                      void api(`/customers/${c.id}`, {
                        method: "DELETE",
                        body: body({ revision: c.revision }),
                      })
                        .then(() => {
                          void refresh();
                          notify("Customer removed.");
                        })
                        .catch((e) => notify(e.message, true));
                  }}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="panel">
          <Empty
            title={search ? "No matching customers" : "No customers yet"}
            description={
              search
                ? "Try another name or email address."
                : "Save customer details to reuse on invoices."
            }
          >
            {search ? (
              <button className="button" onClick={() => setSearch("")}>
                Clear search
              </button>
            ) : (
              <button className="button primary" onClick={() => edit("new")}>
                <Users size={16} /> Add a customer
              </button>
            )}
          </Empty>
        </div>
      )}
      {editing && (
        <Modal
          title={editing === "new" ? "Add customer" : "Edit customer"}
          onClose={() => setEditing(null)}
        >
          {editing === "new" && (
            <WalkthroughGuide
              dialog
              onlyFor="customer"
              title={showName ? "Who will you bill?" : "Save this contact"}
              detail={
                showName
                  ? "Enter their name. Add an email and billing address if you have them, then choose Save customer."
                  : "Choose Save customer to make this contact available in the invoice editor."
              }
            />
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <PartyFields
              value={party}
              onChange={setParty}
              onNameFocusChange={setEditingName}
              nameTarget={
                editing === "new" && showName ? "customer" : undefined
              }
            />
            <div className="modal-actions">
              <button
                type="button"
                className="button"
                onClick={() => setEditing(null)}
              >
                Cancel
              </button>
              <button
                className="button primary"
                data-walkthrough={
                  editing === "new" && !showName ? "customer" : undefined
                }
                disabled={busy || !party.name.trim()}
              >
                {busy ? "Saving…" : "Save customer"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
export function Presets({ notify }: PageProps) {
  const [loadError, setLoadError] = useState("");
  const [items, setItems] = useState<Preset[]>([]);
  const [record, setRecord] = useState<SettingsRecord>();
  const [editing, setEditing] = useState<Preset | "new" | null>(null);
  const [name, setName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [branding, setBranding] = useState<Branding>(defaultBranding);
  const [busy, setBusy] = useState(false);
  async function refresh() {
    const [styles, settings] = await Promise.all([
      allPages<Preset>("/presets"),
      api<SettingsRecord>("/settings"),
    ]);
    setItems(styles);
    setRecord(settings);
  }
  function load() {
    setLoadError("");
    void refresh().catch((e) => setLoadError(e.message));
  }
  useEffect(load, []);
  if (loadError) return <ReloadPage error={loadError} retry={load} />;
  function edit(p: Preset | "new") {
    setUploading(false);
    setEditing(p);
    setName(p === "new" ? "" : p.name);
    setBranding(p === "new" ? { ...defaultBranding, labels: {} } : p.branding);
  }
  async function save() {
    if (!editing) return;
    setBusy(true);
    try {
      await api(`/presets${editing === "new" ? "" : `/${editing.id}`}`, {
        method: editing === "new" ? "POST" : "PUT",
        body: body({
          name,
          branding,
          ...(editing !== "new" ? { revision: editing.revision } : {}),
        }),
      });
      setEditing(null);
      await refresh();
      notify("Branding preset saved.");
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <h1>Branding presets</h1>
        <button className="button primary" onClick={() => edit("new")}>
          <Plus size={16} /> New preset
        </button>
      </div>
      {!record ? (
        <div className="loading-state" role="status">
          Loading presets…
        </div>
      ) : items.length ? (
        <div className="preset-grid">
          {items.map((p) => (
            <div className="panel preset-card" key={p.id}>
              <div
                className={`preset-preview ${p.branding.template}`}
                aria-hidden="true"
                style={
                  {
                    "--invoice-accent": p.branding.accentColor,
                  } as React.CSSProperties
                }
              >
                <div className="preset-sheet">
                  <div className="preset-sheet-header">
                    <span>
                      {record.settings.business.name || "Your business"}
                    </span>
                    <b>{p.branding.labels.title || "INVOICE"}</b>
                  </div>
                  <div className="preset-lines">
                    <i />
                    <i />
                    <i />
                    <i />
                  </div>
                  <div className="preset-total">
                    TOTAL <b>1,250.00</b>
                  </div>
                  <div className="preset-lines small">
                    <i />
                    <i />
                  </div>
                </div>
              </div>
              <div className="preset-info">
                <div>
                  <h2 id={`preset-name-${p.id}`}>{p.name}</h2>
                  <p className="muted">
                    {p.branding.template === "classic" ? "Classic" : "Modern"} ·{" "}
                    {p.branding.paper === "a4" ? "A4" : "US Letter"} ·{" "}
                    {
                      {
                        sans: "Noto Sans",
                        serif: "Noto Serif",
                        mono: "Noto Mono",
                      }[p.branding.font]
                    }
                  </p>
                </div>
                <button
                  className="icon-button"
                  aria-label={`Edit preset ${p.name}`}
                  onClick={() => edit(p)}
                >
                  <Pencil size={16} />
                </button>
              </div>
              <div className="preset-actions">
                <button
                  className={`text-button ${record.settings.defaultPresetId === p.id ? "is-default" : ""}`}
                  aria-describedby={`preset-name-${p.id}`}
                  aria-pressed={record.settings.defaultPresetId === p.id}
                  onClick={() => {
                    void api<SettingsRecord>("/settings", {
                      method: "PUT",
                      body: body({
                        ...record,
                        settings: {
                          ...record.settings,
                          defaultPresetId:
                            record.settings.defaultPresetId === p.id
                              ? null
                              : p.id,
                        },
                      }),
                    })
                      .then((r) => {
                        setRecord(r);
                        notify("Default preset updated.");
                      })
                      .catch((e) => notify(e.message, true));
                  }}
                >
                  <Star size={14} />
                  {record.settings.defaultPresetId === p.id
                    ? "Default preset"
                    : "Set as default"}
                </button>
                <button
                  className="icon-button danger"
                  aria-label={`Delete preset ${p.name}`}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Delete this preset? Existing invoices will retain their style.",
                      )
                    )
                      void api(`/presets/${p.id}`, {
                        method: "DELETE",
                        body: body({ revision: p.revision }),
                      })
                        .then(() => {
                          load();
                          notify("Preset deleted.");
                        })
                        .catch((e) => notify(e.message, true));
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="panel">
          <Empty
            title="No branding presets yet"
            description="Save your logo, colors, and labels for reuse."
          >
            <button className="button primary" onClick={() => edit("new")}>
              <Palette size={16} /> Create a preset
            </button>
          </Empty>
        </div>
      )}
      {editing && (
        <Modal
          title={
            editing === "new" ? "New branding preset" : "Edit branding preset"
          }
          onClose={() => setEditing(null)}
        >
          <Field label="Preset name">
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Studio, Consulting, Retail"
            />
          </Field>
          <BrandingFields
            onUploading={setUploading}
            value={branding}
            onChange={setBranding}
            onError={(m) => notify(m, true)}
          />
          <div className="modal-actions">
            <button className="button" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button
              className="button primary"
              disabled={busy || uploading || !name.trim()}
              onClick={() => void save()}
            >
              {busy ? "Saving…" : "Save preset"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
export function SettingsPage({ notify }: PageProps) {
  const tour = useWalkthrough();
  const [editingName, setEditingName] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [record, setRecord] = useState<SettingsRecord>();
  const [uploading, setUploading] = useState(false);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [busy, setBusy] = useState(false);
  function load() {
    setLoadError("");
    Promise.all([
      api<SettingsRecord>("/settings"),
      allPages<Preset>("/presets"),
    ])
      .then(([r, p]) => {
        setRecord(r);
        setPresets(p);
      })
      .catch((e) => setLoadError(e.message));
  }
  useEffect(load, []);
  if (loadError)
    return (
      <>
        <WalkthroughGuide />
        <ReloadPage error={loadError} retry={load} />
      </>
    );
  if (!record)
    return (
      <div className="loading-state" role="status">
        Loading business settings…
      </div>
    );
  const settings = record.settings;
  const update = <K extends keyof typeof settings>(
    k: K,
    v: (typeof settings)[K],
  ) => {
    setDirty(true);
    setRecord({ ...record, settings: { ...settings, [k]: v } });
  };
  async function save() {
    setBusy(true);
    try {
      setRecord(
        await api<SettingsRecord>("/settings", {
          method: "PUT",
          body: body(record),
        }),
      );
      window.dispatchEvent(new Event("business-updated"));
      notify("Business settings saved.");
      setDirty(false);
      tour.complete("business");
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  // This form has no invoice-style autosave. A walkthrough action must not
  // navigate away from changes if someone skipped the business step.
  const protectChanges =
    tour.step !== "business" && (dirty || uploading || busy);
  const showName = editingName || !settings.business.name.trim();
  return (
    <>
      <WalkthroughGuide
        blocked={protectChanges}
        title={
          tour.step === "business"
            ? showName
              ? "Name your business"
              : "Save your business details"
            : undefined
        }
        detail={
          protectChanges
            ? "Save your changes to business settings before continuing."
            : tour.step === "business"
              ? showName
                ? "Enter the name customers should see. Add an address if you like, then choose Save settings."
                : "Choose Save settings to reuse these details on new invoices."
              : undefined
        }
      />
      <div className="page-heading settings-heading">
        <h1>Business settings</h1>
        <button
          className="button primary"
          data-walkthrough={showName ? undefined : "business"}
          disabled={busy || uploading}
          onClick={() => void save()}
        >
          <Save size={16} />
          {busy ? "Saving…" : "Save settings"}
        </button>
      </div>
      {!tour.step && <WalkthroughSettings />}
      <fieldset className="settings-layout" disabled={busy}>
        <div>
          <section className="panel settings-section">
            <div className="section-title">
              <Building2 size={20} />
              <div>
                <h2>Business details</h2>
              </div>
            </div>
            <PartyFields
              value={settings.business}
              onChange={(p) => update("business", p)}
              nameTarget={showName ? "business" : undefined}
              onNameFocusChange={setEditingName}
            />
          </section>
          <section className="panel settings-section">
            <div className="section-title">
              <FileText size={20} />
              <div>
                <h2>Invoice defaults</h2>
                <p>Changes apply to new invoices.</p>
              </div>
            </div>
            <div className="form-grid two">
              <Field label="Currency">
                <CurrencyPicker
                  value={settings.currency}
                  onChange={(value) => update("currency", value)}
                />
              </Field>
              <Field label="Date & number format">
                <Select
                  value={settings.locale}
                  onChange={(choice) =>
                    update("locale", choice as typeof settings.locale)
                  }
                  options={localeOptions}
                />
              </Field>
              <Field label="Number prefix">
                <input
                  value={settings.numberPrefix}
                  onChange={(e) => update("numberPrefix", e.target.value)}
                  placeholder="INV-"
                />
              </Field>
              <Field
                label="Next invoice number"
                hint="The counter can move forward, never backward."
              >
                <input
                  type="number"
                  min={1}
                  max={999999999}
                  value={settings.nextNumber}
                  onChange={(e) => update("nextNumber", Number(e.target.value))}
                />
              </Field>
            </div>
            <Field label="Default preset">
              <PresetPicker
                label="Default preset"
                placeholder="Use business branding"
                presets={presets}
                value={settings.defaultPresetId || ""}
                onChange={(id) => update("defaultPresetId", id || null)}
              />
            </Field>
          </section>
        </div>
        <section className="panel settings-section">
          <div className="section-title">
            <Palette size={20} />
            <div>
              <h2>Business branding</h2>
            </div>
          </div>
          <BrandingFields
            onUploading={setUploading}
            value={settings.branding}
            onChange={(b) => update("branding", b)}
            onError={(m) => notify(m, true)}
          />
        </section>
      </fieldset>
    </>
  );
}
