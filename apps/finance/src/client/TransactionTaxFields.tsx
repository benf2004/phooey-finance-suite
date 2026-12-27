import { Select } from "../../../../packages/shared/Select";
import { Field } from "./ui";

export function TransactionTaxFields({
  jurisdiction,
  year,
  setJurisdiction,
  setTaxYear,
}: {
  jurisdiction: string;
  year: string;
  setJurisdiction: (value: string) => void;
  setTaxYear: (value: string) => void;
}) {
  return (
    <div className="field-row">
      <Field label="Jurisdiction">
        <Select
          required
          value={jurisdiction}
          onChange={setJurisdiction}
          options={[
            { value: "", label: "Choose…", disabled: true },
            { value: "federal", label: "Federal" },
            { value: "state", label: "State" },
          ]}
        />
      </Field>
      <Field label="Tax year">
        <input
          type="number"
          min="2000"
          max="2100"
          required
          value={year}
          onChange={(e) => setTaxYear(e.target.value)}
        />
      </Field>
    </div>
  );
}
