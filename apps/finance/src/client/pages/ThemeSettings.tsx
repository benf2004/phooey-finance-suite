import { Sun, Moon } from "lucide-react";
import { Select } from "../../../../../packages/shared/Select";
import { useWorkspace } from "../context";
import { Field, Panel } from "../ui";

export function ThemeSettings() {
  const { theme, setTheme } = useWorkspace();
  return (
    <Panel title="Theme">
      <div className="panel-body form-stack">
        <Field label="Color theme">
          <Select
            value={theme}
            onChange={(choice) =>
              setTheme(choice === "dark" ? "dark" : "light")
            }
            options={[
              { value: "light", label: "Light", icon: Sun },
              { value: "dark", label: "Dark", icon: Moon },
            ]}
          />
        </Field>
        <p className="inline-note">Your choice is saved in this browser.</p>
      </div>
    </Panel>
  );
}
