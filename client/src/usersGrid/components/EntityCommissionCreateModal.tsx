import React, { useCallback, useEffect, useMemo, useRef } from "react";
import ThemeToggleButton from "../../components/ThemeToggleButton";
import type { EditableField, FieldGroup, PlacePickerConfig, SpecializationPickerConfig } from "./EntityCommissionProfilePanel";
import { MultiValueEditor } from "./EntityCommissionProfilePanel";
import HierarchyEditor from "./HierarchyEditor";
import FieldSelectInput, { type FieldPickerConfig } from "./FieldSelectInput";
import { DraftIcoInput } from "./IcoField";
import "./EntityCommissionProfilePanel.css";

type FieldValues = Record<string, string | string[]>;

export interface OtherSectionOption {
  key: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export type { FieldPickerConfig };

interface EntityCommissionCreateModalProps {
  open: boolean;
  title: string;
  entityTitle: string;
  commissionTitle: string;
  entityGroups: FieldGroup[];
  commissionGroups: FieldGroup[];
  entityValues: FieldValues;
  commissionValues: FieldValues;
  isSubmitting?: boolean;
  submitLabel?: string;
  includeCommission: boolean;
  includeCommissionLabel?: string;
  otherSectionOptions?: OtherSectionOption[];
  fieldPicker?: FieldPickerConfig;
  specializationPicker?: SpecializationPickerConfig;
  placePicker?: PlacePickerConfig;
  onClose: () => void;
  onEntityChange: (key: string, value: string | string[]) => void;
  onCommissionChange: (key: string, value: string | string[]) => void;
  onIncludeCommissionChange: (checked: boolean) => void;
  onSubmit: () => void | Promise<void>;
  files?: File[];
  onFilesChange?: (files: File[]) => void;
}

interface DraftFieldProps {
  field: FieldGroup["fields"][number];
  value: string | string[];
  onChange: (key: string, value: string | string[]) => void;
  disabled?: boolean;
  fieldPicker?: FieldPickerConfig;
  specializationPicker?: SpecializationPickerConfig;
  placePicker?: PlacePickerConfig;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>, fieldType: FieldGroup["fields"][number]["type"]) => void;
}

const normalizeFieldOptions = (options: EditableField['options']) =>
  (options || []).map((option) => (
    typeof option === 'string'
      ? { value: option, label: option }
      : option
  ));

const DraftField: React.FC<DraftFieldProps> = ({ field, value, onChange, disabled = false, fieldPicker, specializationPicker, placePicker, onKeyDown }) => {
  // Multi-value fields (Obor, Společnost, Kraj, Lokalita) use the same add/remove
  // editor as the profile panel. The draft stores the serialized scalar / JSON
  // array string, so submission passes it straight through.
  if (field.type === "multi-value") {
    return (
      <MultiValueEditor
        field={{ ...field, value: value ?? "" }}
        onSave={(keyOrUpdates, next) => {
          if (typeof keyOrUpdates !== "string") {
            for (const [key, entry] of Object.entries(keyOrUpdates)) {
              onChange(key, typeof entry === "boolean" ? String(entry) : (entry ?? ""));
            }
            return;
          }
          onChange(keyOrUpdates, typeof next === "boolean" ? String(next) : (next ?? ""));
        }}
        fieldPicker={fieldPicker}
        specializationPicker={specializationPicker}
        placePicker={placePicker}
        commitOnChange
      />
    );
  }

  // A hierarchy field owns several draft keys at once (the tree plus the flat
  // mirrors it derives), so it writes them one after another — the draft state
  // updates functionally, so the batch lands whole.
  if (field.type === "hierarchy") {
    return (
      <HierarchyEditor
        kind={field.hierarchyKind ?? "company"}
        source={field.hierarchySource}
        onSave={(updates) => {
          for (const [key, entry] of Object.entries(updates)) onChange(key, entry ?? "");
        }}
        fieldPicker={fieldPicker}
        specializationPicker={specializationPicker}
        regionOptions={field.hierarchyParentOptions}
        parentPlaceholder={field.placeholder}
        commitOnChange
      />
    );
  }

  if (field.type === "field-select" && fieldPicker) {
    return (
      <FieldSelectInput
        value={Array.isArray(value) ? "" : value}
        placeholder={field.placeholder || field.label}
        disabled={disabled}
        fieldOptions={fieldPicker.fieldOptions}
        groupedFieldOptions={fieldPicker.groupedFieldOptions}
        onChange={(nextValue) => onChange(field.key, nextValue)}
        onCreateFieldOption={fieldPicker.onCreateFieldOption}
        onDeleteFieldOption={fieldPicker.onDeleteFieldOption}
      />
    );
  }

  if (field.type === "textarea") {
    return (
      <textarea
        className="editable-input textarea"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(field.key, event.target.value)}
        onKeyDown={(event) => onKeyDown?.(event, field.type)}
        placeholder={field.placeholder || field.label}
        rows={4}
      />
    );
  }

  if (field.type === "select") {
    const options = normalizeFieldOptions(field.options);

    return (
      <select
        className="editable-input select"
        value={Array.isArray(value) ? "" : value}
        disabled={disabled}
        onChange={(event) => onChange(field.key, event.target.value)}
        onKeyDown={(event) => onKeyDown?.(event, field.type)}
      >
        <option value="">- Vyberte -</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }

  if (field.type === "multi-select") {
    const options = normalizeFieldOptions(field.options);
    const selectedValues = Array.isArray(value) ? value : [];

    return (
      <div className="editable-field editing editable-field-multiselect ec-create-multiselect">
        <div className="editable-multiselect-list">
          {options.map((option) => {
            const isSelected = selectedValues.includes(option.value);

            return (
              <label key={option.value} className={`editable-multiselect-option ${isSelected ? 'selected' : ''}`}>
                <input
                  type="checkbox"
                  checked={isSelected}
                  disabled={disabled}
                  onChange={() => {
                    onChange(
                      field.key,
                      isSelected
                        ? selectedValues.filter((item) => item !== option.value)
                        : [...selectedValues, option.value]
                    );
                  }}
                />
                <span className="editable-multiselect-copy">
                  <span className="editable-multiselect-label">{option.label}</span>
                  {option.description ? <span className="editable-multiselect-description">{option.description}</span> : null}
                </span>
              </label>
            );
          })}
        </div>
      </div>
    );
  }

  if (field.type === "ico") {
    return (
      <DraftIcoInput
        value={Array.isArray(value) ? "" : value}
        disabled={disabled}
        onChange={(next) => onChange(field.key, next)}
        // "Doplnit z ARES" writes into the draft: name, company tree, Kraj /
        // Lokalita and notes, key by key like a tree edit.
        fill={
          field.hierarchySource
            ? {
                source: field.hierarchySource,
                onApply: (updates) => {
                  for (const [key, entry] of Object.entries(updates)) onChange(key, entry ?? "");
                },
              }
            : undefined
        }
      />
    );
  }

  if (field.type === "date") {
    return (
      <input
        type="date"
        className="editable-input date"
        value={Array.isArray(value) ? "" : value}
        disabled={disabled}
        onChange={(event) => onChange(field.key, event.target.value)}
        onKeyDown={(event) => onKeyDown?.(event, field.type)}
      />
    );
  }

  return (
    <input
      type="text"
      className="editable-input"
      value={Array.isArray(value) ? value.join(', ') : value}
      disabled={disabled}
      onChange={(event) => onChange(field.key, event.target.value)}
      onKeyDown={(event) => onKeyDown?.(event, field.type)}
      placeholder={field.placeholder || field.label}
    />
  );
};

interface DraftFieldGroupProps {
  group: FieldGroup;
  values: FieldValues;
  onChange: (key: string, value: string | string[]) => void;
  disabled?: boolean;
  fieldPicker?: FieldPickerConfig;
  specializationPicker?: SpecializationPickerConfig;
  placePicker?: PlacePickerConfig;
  onFieldKeyDown?: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>, fieldType: FieldGroup["fields"][number]["type"]) => void;
}

const DraftFieldGroup: React.FC<DraftFieldGroupProps> = ({ group, values, onChange, disabled = false, fieldPicker, specializationPicker, placePicker, onFieldKeyDown }) => {
  const colorClass = group.color ? `group-${group.color}` : "";

  return (
    <div className={`field-group ${colorClass}`}>
      <h4 className="field-group-title">{group.title}</h4>
      <div className="field-group-content">
        {group.fields.map((field) => (
          <div key={field.key} data-ui={`field-${field.key}`} className={`field-row ${field.isMultiline ? "multiline" : ""}`}>
            <label className="field-label">{field.label}</label>
            <div className="editable-field editing ec-create-field">
              <DraftField
                field={field}
                value={values[field.key] || ""}
                onChange={onChange}
                disabled={disabled}
                fieldPicker={fieldPicker}
                specializationPicker={specializationPicker}
                placePicker={placePicker}
                onKeyDown={onFieldKeyDown}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

const EntityCommissionCreateModal: React.FC<EntityCommissionCreateModalProps> = ({
  open,
  title,
  entityTitle,
  commissionTitle,
  entityGroups,
  commissionGroups,
  entityValues,
  commissionValues,
  isSubmitting = false,
  submitLabel = "Vytvořit",
  includeCommission,
  includeCommissionLabel = "Vytvořit rovnou i zakázku",
  otherSectionOptions,
  fieldPicker,
  specializationPicker,
  placePicker,
  onClose,
  onEntityChange,
  onCommissionChange,
  onIncludeCommissionChange,
  onSubmit,
  files,
  onFilesChange
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useMemo(() => `entity-create-modal-${title.replace(/\s+/g, "-").toLowerCase()}`, [title]);

  const focusField = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    element.focus();

    if (element instanceof HTMLInputElement && element.type !== "date") {
      element.select();
    }

    if (element instanceof HTMLTextAreaElement) {
      element.select();
    }
  }, []);

  const getNavigableFields = useCallback(() => {
    if (!panelRef.current) return [];

    return Array.from(
      panelRef.current.querySelectorAll<HTMLElement>(".ec-create-field .editable-input:not(:disabled)")
    );
  }, []);

  const moveToAdjacentField = useCallback((current: HTMLElement, direction: 1 | -1) => {
    const fields = getNavigableFields();
    const currentIndex = fields.indexOf(current);

    if (currentIndex === -1) {
      return;
    }

    const nextField = fields[currentIndex + direction] ?? null;

    if (nextField) {
      focusField(nextField);
      return;
    }

    if (direction === 1) {
      const submitButton = panelRef.current?.querySelector<HTMLElement>(".ec-create-action.primary:not(:disabled)") ?? null;
      focusField(submitButton);
    }
  }, [focusField, getNavigableFields]);

  const handleFieldKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>, fieldType: FieldGroup["fields"][number]["type"]) => {
    const target = event.currentTarget;

    if (event.key === "Enter") {
      const isTextarea = fieldType === "textarea";
      const shouldKeepNewLine = isTextarea && event.shiftKey;

      if (!shouldKeepNewLine) {
        event.preventDefault();
        moveToAdjacentField(target, 1);
      }
      return;
    }

    if (fieldType === "select" || fieldType === "textarea") {
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveToAdjacentField(target, 1);
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveToAdjacentField(target, -1);
    }
  }, [moveToAdjacentField]);

  useEffect(() => {
    if (!open) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      focusField(getNavigableFields()[0] ?? null);
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [focusField, getNavigableFields, open]);

  const handleOverlayMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) {
      onClose();
    }
  }, [onClose]);

  const handleFileInputChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    if (!onFilesChange || !event.target.files?.length) {
      return;
    }

    onFilesChange([...(files ?? []), ...Array.from(event.target.files)]);
    event.target.value = "";
  }, [files, onFilesChange]);

  const handleRemoveFile = useCallback((index: number) => {
    if (!onFilesChange || !files) {
      return;
    }

    onFilesChange(files.filter((_, fileIndex) => fileIndex !== index));
  }, [files, onFilesChange]);

  if (!open) {
    return null;
  }

  return (
    <div className="ec-profile-overlay" onMouseDown={handleOverlayMouseDown} role="presentation">
      <div className="ec-profile-panel ec-create-panel" ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="ec-profile-header">
          <div className="ec-profile-header-info">
            <span className="ec-profile-type">Nový záznam</span>
            <h2 className="ec-profile-title" id={titleId}>{title}</h2>
          </div>
          <div className="ec-profile-header-actions">
            {/* Hidden on a phone, like the profile's: the switch is in the menu. */}
            <span className="ec-profile-theme"><ThemeToggleButton variant="icon" /></span>
            <button type="button" className="ec-profile-close" onClick={onClose} aria-label="Zavřít">
              <svg width="20" height="20" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                <path d="M5 5L15 15M15 5L5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </header>

        <div className="ec-profile-body">
          <div className="ec-profile-main">
            <div className="ec-profile-columns">
              <div className="ec-profile-column entity-column">
                <div className="ec-column-header">
                  <div className="ec-create-commission-header">
                    <h3 className="ec-column-title">{entityTitle}</h3>
                    {otherSectionOptions && otherSectionOptions.length > 0 ? (
                      <div className="ec-create-checkbox-group">
                        {otherSectionOptions.map((option) => (
                          <label key={option.key} className="ec-create-checkbox">
                            <input
                              type="checkbox"
                              checked={option.checked}
                              onChange={(event) => option.onChange(event.target.checked)}
                            />
                            <span>{option.label}</span>
                          </label>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="ec-column-content">
                  {entityGroups.map((group, index) => (
                    <DraftFieldGroup
                      key={`entity-group-${index}`}
                      group={group}
                      values={entityValues}
                      onChange={onEntityChange}
                      fieldPicker={fieldPicker}
                      specializationPicker={specializationPicker}
                      placePicker={placePicker}
                      onFieldKeyDown={handleFieldKeyDown}
                    />
                  ))}
                </div>
              </div>

              <div className="ec-profile-column commission-column">
                <div className="ec-column-header">
                  <div className="ec-create-commission-header">
                    <h3 className="ec-column-title">{commissionTitle}</h3>
                    <label className="ec-create-checkbox">
                      <input
                        type="checkbox"
                        checked={includeCommission}
                        onChange={(event) => onIncludeCommissionChange(event.target.checked)}
                      />
                      <span>{includeCommissionLabel}</span>
                    </label>
                  </div>
                </div>
                <div className={`ec-column-content ${includeCommission ? "" : "ec-column-content-disabled"}`}>
                  {commissionGroups.map((group, index) => (
                    <DraftFieldGroup
                      key={`commission-group-${index}`}
                      group={group}
                      values={commissionValues}
                      onChange={onCommissionChange}
                      disabled={!includeCommission}
                      onFieldKeyDown={handleFieldKeyDown}
                    />
                  ))}
                </div>
              </div>
            </div>

            {onFilesChange && (
              <section className="ec-create-documents" aria-label="Dokumenty k vytvoření">
                <div className="ec-create-documents-header">
                  <div>
                    <h3 className="ec-create-documents-title">Dokumenty</h3>
                    <p className="ec-create-documents-subtitle">Nahrajte přílohy hned při vytvoření záznamu.</p>
                  </div>
                  <label className="ec-create-documents-picker">
                    <input
                      type="file"
                      multiple
                      onChange={handleFileInputChange}
                      disabled={isSubmitting}
                    />
                    <span>Přidat dokumenty</span>
                  </label>
                </div>

                {files && files.length > 0 ? (
                  <ul className="ec-create-documents-list">
                    {files.map((file, index) => (
                      <li key={`${file.name}-${index}`} className="ec-create-documents-item">
                        <span className="ec-create-documents-name">{file.name}</span>
                        <button
                          type="button"
                          className="ec-create-documents-remove"
                          onClick={() => handleRemoveFile(index)}
                          disabled={isSubmitting}
                        >
                          Odebrat
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="ec-create-documents-empty">Zatím nejsou vybrány žádné dokumenty.</p>
                )}
              </section>
            )}

            <div className="ec-create-actions">
              <button type="button" className="ec-create-action secondary" onClick={onClose} disabled={isSubmitting}>
                Zrušit
              </button>
              <button type="button" className="ec-create-action primary" onClick={onSubmit} disabled={isSubmitting}>
                {isSubmitting ? "Ukládám..." : submitLabel}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default EntityCommissionCreateModal;