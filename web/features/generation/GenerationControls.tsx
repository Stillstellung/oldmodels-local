/// <reference types="next" />
'use client';

import { FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  type Model,
  type Run,
  type RunRequest,
  type SandboxClient,
} from '@/web/lib/client';
import styles from './GenerationControls.module.css';

export type GenerationControlsProps = {
  model: Model;
  client: Pick<SandboxClient, 'createRun'>;
  onCreated: (run: Run) => void;
  disabled?: boolean;
};

type Parameters = RunRequest['parameters'];
type FieldErrors = Record<string, string>;

const SEED_MAX = 4294967295;
const DEFAULT_PROMPT_MAX = 500;

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function cloneParameters(parameters: Parameters): Parameters {
  return structuredClone(parameters);
}

function parseSeed(raw: string): { ok: true; value: number | null } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, message: 'Seed must be an integer from 0 to 4294967295.' };
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 0 || value > SEED_MAX) {
    return { ok: false, message: 'Seed must be an integer from 0 to 4294967295.' };
  }
  return { ok: true, value };
}

function validatePrompt(prompt: string, maxCharacters: number): string | null {
  const length = codePointLength(prompt);
  if (length === 0 || !/\S/.test(prompt)) {
    return 'Prompt must contain non-whitespace text.';
  }
  if (length > maxCharacters) {
    return `Prompt exceeds ${maxCharacters} characters (${length}).`;
  }
  return null;
}

function parametersValid(parameters: Parameters | null): boolean {
  if (!parameters) return false;
  switch (parameters.model_id) {
    case 'sdxl':
      return parameters.width === 1024 && parameters.height === 1024 && parameters.image_count === 1 &&
        parameters.guidance_scale === 7.5 && parameters.sampler === 'euler' &&
        ('refiner' in parameters ? parameters.refiner === true && parameters.steps === 40 && parameters.denoising_split === 0.8 : parameters.steps === 25);
    case 'sd-1-4':
      return (
        Number.isInteger(parameters.steps) &&
        parameters.steps >= 20 &&
        parameters.steps <= 50 &&
        typeof parameters.guidance_scale === 'number' &&
        parameters.guidance_scale >= 1 &&
        parameters.guidance_scale <= 12
      );
    case 'dalle-mega':
      return parameters.image_count === 1;
    case 'dalle-mini':
      return parameters.image_count === 1 || parameters.image_count === 4;
    case 'vqgan-clip':
      return (
        Number.isInteger(parameters.iterations) &&
        parameters.iterations >= 100 &&
        parameters.iterations <= 400
      );
    case 'deepdream':
      return (
        Number.isInteger(parameters.iterations_per_octave) &&
        parameters.iterations_per_octave >= 5 &&
        parameters.iterations_per_octave <= 20 &&
        Number.isInteger(parameters.octaves) &&
        parameters.octaves >= 1 &&
        parameters.octaves <= 4
      );
    default:
      return false;
  }
}

export function GenerationControls(props: GenerationControlsProps) {
  const { model } = props;
  return <GenerationControlsForm key={`${model.model_id}:${model.accession_id}:${model.runtime_id}`} {...props} />;
}

function GenerationControlsForm({ model, client, onCreated, disabled = false }: GenerationControlsProps) {
  const instanceId = useId();
  const mounted = useRef(false);
  const isImage = model.input_kind === 'image';
  const promptMax = model.prompt_limits?.max_characters ?? DEFAULT_PROMPT_MAX;
  const firstPresetId = model.presets[0]?.preset_id ?? '';

  const [prompt, setPrompt] = useState('');
  const [seedText, setSeedText] = useState('');
  const [presetId, setPresetId] = useState(firstPresetId);
  const [parameters, setParameters] = useState<Parameters | null>(() =>
    model.presets[0] ? cloneParameters(model.presets[0].parameters) : null,
  );
  const [sourceImageId, setSourceImageId] = useState(model.source_images[0]?.source_image_id ?? '');
  const [pending, setPending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const idempotencyKeyRef = useRef(newIdempotencyKey());
  const lastPayloadJsonRef = useRef<string | null>(null);
  const pendingRef = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const selectedPreset = useMemo(
    () => model.presets.find((preset) => preset.preset_id === presetId) ?? null,
    [model.presets, presetId],
  );

  const availabilityBlocked = model.availability !== 'runnable';
  const identityReady = Boolean(model.accession_id && model.runtime_id);
  const seedParsed = parseSeed(seedText);
  const promptError = !isImage ? validatePrompt(prompt, promptMax) : null;
  const sourceReady = !isImage || model.source_images.some(image => image.source_image_id === sourceImageId);
  const paramsReady = parametersValid(parameters);

  const canSubmit =
    !disabled &&
    !pending &&
    !availabilityBlocked &&
    identityReady &&
    Boolean(selectedPreset) &&
    paramsReady &&
    seedParsed.ok &&
    sourceReady &&
    (isImage || !promptError);

  const waitLabel =
    model.wait_estimate_seconds === null || model.wait_estimate_seconds === undefined
      ? 'unknown'
      : `${model.wait_estimate_seconds}s`;

  const creditCost = selectedPreset && JSON.stringify(parameters) === JSON.stringify(selectedPreset.parameters)
    ? selectedPreset.credit_cost : null;

  const buildRequest = useCallback((): RunRequest | null => {
    if (!model.accession_id || !model.runtime_id || !presetId || !parameters || !parametersValid(parameters)) {
      return null;
    }
    const seedResult = parseSeed(seedText);
    if (!seedResult.ok) return null;

    if (isImage) {
      if (!sourceReady) return null;
      return {
        contract_version: '0.1.0',
        model_id: model.model_id,
        accession_id: model.accession_id,
        runtime_id: model.runtime_id,
        preset_id: presetId,
        seed: seedResult.value,
        parameters,
        input: { kind: 'image', source_image_id: sourceImageId },
      };
    }

    if (validatePrompt(prompt, promptMax)) return null;
    return {
      contract_version: '0.1.0',
      model_id: model.model_id,
      accession_id: model.accession_id,
      runtime_id: model.runtime_id,
      preset_id: presetId,
      seed: seedResult.value,
      parameters,
      input: { kind: 'text', prompt },
    };
  }, [isImage, model, parameters, presetId, prompt, promptMax, seedText, sourceImageId, sourceReady]);

  function onPresetChange(nextId: string) {
    setPresetId(nextId);
    const next = model.presets.find((preset) => preset.preset_id === nextId);
    setParameters(next ? cloneParameters(next.parameters) : null);
    setFieldErrors((prev) => {
      const nextErrors = { ...prev };
      delete nextErrors.preset_id;
      delete nextErrors.parameters;
      return nextErrors;
    });
  }

  function updateParameters(mutator: (current: Parameters) => Parameters) {
    setParameters((current) => (current ? mutator(cloneParameters(current)) : current));
    setFieldErrors((prev) => {
      const nextErrors = { ...prev };
      delete nextErrors.parameters;
      return nextErrors;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingRef.current) return;

    const nextFieldErrors: FieldErrors = {};
    if (!isImage) {
      const err = validatePrompt(prompt, promptMax);
      if (err) nextFieldErrors.prompt = err;
    } else if (!sourceImageId) {
      nextFieldErrors.source_image_id = 'Select an approved source image.';
    }
    const seedResult = parseSeed(seedText);
    if (!seedResult.ok) nextFieldErrors.seed = seedResult.message;
    if (!presetId) nextFieldErrors.preset_id = 'Select a preset.';
    if (!parametersValid(parameters)) nextFieldErrors.parameters = 'Parameters are out of range.';

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setFormError(null);
      return;
    }

    const request = buildRequest();
    if (!request || !canSubmit) {
      setFormError('Submission is not available for this model state.');
      return;
    }

    const payloadJson = JSON.stringify(request);
    if (lastPayloadJsonRef.current !== payloadJson) {
      idempotencyKeyRef.current = newIdempotencyKey();
      lastPayloadJsonRef.current = payloadJson;
    }

    pendingRef.current = true;
    setPending(true);
    setFormError(null);
    setFieldErrors({});

    try {
      const run = await client.createRun(request, idempotencyKeyRef.current);
      if (!mounted.current) return;
      idempotencyKeyRef.current = newIdempotencyKey();
      lastPayloadJsonRef.current = null;
      onCreated(run);
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiError) {
        const rawField = error.detail.field ?? '';
        const field = rawField === 'input.prompt' ? 'prompt' : rawField === 'input.source_image_id' ? 'source_image_id'
          : rawField.startsWith('parameters.') ? 'parameters' : rawField;
        if (['prompt', 'source_image_id', 'parameters', 'seed', 'preset_id'].includes(field)) {
          setFieldErrors({ [field]: error.detail.message });
          setFormError(null);
        } else {
          setFormError(error.detail.message);
        }
      } else if (error instanceof Error) {
        setFormError(error.message);
      } else {
        setFormError('The service could not complete this request.');
      }
    } finally {
      if (mounted.current) {
        pendingRef.current = false;
        setPending(false);
      }
    }
  }

  const controlsDisabled = disabled || pending || availabilityBlocked;

  return (
    <form className={styles.root} onSubmit={handleSubmit} noValidate>
      <header className={styles.header}>
        <h2 className={styles.title}>{model.name}</h2>
        <p className={styles.meta}>
          Availability: {model.availability}
          {availabilityBlocked && model.availability_reason ? ` — ${model.availability_reason}` : null}
        </p>
        <p className={styles.meta}>Estimated wait: {waitLabel}</p>
        {creditCost !== null ? <p className={styles.meta}>Credit cost: {creditCost}</p> : null}
      </header>

      {availabilityBlocked && model.availability_reason ? (
        <p className={styles.notice} role="status">
          {model.availability_reason}
        </p>
      ) : null}

      {!isImage ? (
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${instanceId}-generation-prompt`}>
            Prompt
          </label>
          <textarea
            id={`${instanceId}-generation-prompt`}
            className={styles.textarea}
            value={prompt}
            onChange={(event) => {
              setPrompt(event.target.value);
              setFieldErrors((prev) => {
                const next = { ...prev };
                delete next.prompt;
                return next;
              });
            }}
            disabled={controlsDisabled}
            aria-invalid={Boolean(fieldErrors.prompt) || Boolean(prompt && promptError)}
            aria-describedby={`${instanceId}-generation-prompt-help ${instanceId}-generation-prompt-error`}
            rows={5}
          />
          <p id={`${instanceId}-generation-prompt-help`} className={styles.help}>
            {codePointLength(prompt)} / {promptMax} characters. Exact text is preserved.
          </p>
          {fieldErrors.prompt || (prompt && promptError) ? (
            <p id={`${instanceId}-generation-prompt-error`} className={styles.error} role="alert">
              {fieldErrors.prompt ?? promptError}
            </p>
          ) : (
            <span id={`${instanceId}-generation-prompt-error`} className={styles.srOnly} />
          )}
        </div>
      ) : (
        <fieldset className={styles.fieldset} disabled={controlsDisabled}>
          <legend className={styles.label}>Source image</legend>
          <div className={styles.sourceList} role="radiogroup" aria-labelledby={`${instanceId}-generation-source-legend`}>
            <span id={`${instanceId}-generation-source-legend`} className={styles.srOnly}>
              Approved source images
            </span>
            {model.source_images.length === 0 ? (
              <p className={styles.help}>No approved source images are available.</p>
            ) : (
              model.source_images.map((image) => (
                <label key={image.source_image_id} className={styles.sourceOption}>
                  <input
                    type="radio"
                    name={`${instanceId}-source_image_id`}
                    value={image.source_image_id}
                    checked={sourceImageId === image.source_image_id}
                    onChange={() => {
                      setSourceImageId(image.source_image_id);
                      setFieldErrors((prev) => {
                        const next = { ...prev };
                        delete next.source_image_id;
                        return next;
                      });
                    }}
                  />
                  <span>
                    <span className={styles.sourceLabel}>{image.label}</span>
                    <span className={styles.help}>{image.rights_note}</span>
                  </span>
                </label>
              ))
            )}
          </div>
          {fieldErrors.source_image_id ? (
            <p className={styles.error} role="alert">
              {fieldErrors.source_image_id}
            </p>
          ) : null}
        </fieldset>
      )}

      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${instanceId}-generation-preset`}>
          Preset
        </label>
        <select
          id={`${instanceId}-generation-preset`}
          className={styles.select}
          value={presetId}
          onChange={(event) => onPresetChange(event.target.value)}
          disabled={controlsDisabled || model.presets.length === 0}
          aria-invalid={Boolean(fieldErrors.preset_id)}
        >
          {model.presets.length === 0 ? <option value="">No presets</option> : null}
          {model.presets.map((preset) => (
            <option key={preset.preset_id} value={preset.preset_id}>
              {preset.label}
            </option>
          ))}
        </select>
        {fieldErrors.preset_id ? (
          <p className={styles.error} role="alert">
            {fieldErrors.preset_id}
          </p>
        ) : null}
      </div>

      {parameters?.model_id === 'sd-1-4' ? (
        <div className={styles.paramGrid}>
          <p className={styles.fixedNote}>
            Fixed: {parameters.width}×{parameters.height}, sampler {parameters.sampler}, image_count{' '}
            {parameters.image_count}
          </p>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={`${instanceId}-generation-steps`}>
              Steps (20–50)
            </label>
            <input
              id={`${instanceId}-generation-steps`}
              className={styles.input}
              type="number"
              min={20}
              max={50}
              step={1}
              value={parameters.steps}
              disabled={controlsDisabled}
              aria-invalid={Boolean(fieldErrors.parameters)}
              onChange={(event) => {
                const value = Number(event.target.value);
                updateParameters((current) =>
                  current.model_id === 'sd-1-4' && !('image_mode' in current) ? { ...current, steps: value } : current,
                );
              }}
            />
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={`${instanceId}-generation-guidance`}>
              Guidance scale (1–12)
            </label>
            <input
              id={`${instanceId}-generation-guidance`}
              className={styles.input}
              type="number"
              min={1}
              max={12}
              step={0.1}
              value={parameters.guidance_scale}
              disabled={controlsDisabled}
              aria-invalid={Boolean(fieldErrors.parameters)}
              onChange={(event) => {
                const value = Number(event.target.value);
                updateParameters((current) =>
                  current.model_id === 'sd-1-4' && !('image_mode' in current) ? { ...current, guidance_scale: value } : current,
                );
              }}
            />
          </div>
        </div>
      ) : null}

      {parameters?.model_id === 'dalle-mini' ? (
        <div className={styles.paramGrid}>
          <p className={styles.fixedNote}>Fixed: {parameters.width}×{parameters.height}</p>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={`${instanceId}-generation-image-count`}>
              Image count
            </label>
            <select
              id={`${instanceId}-generation-image-count`}
              className={styles.select}
              value={parameters.image_count}
              disabled={controlsDisabled}
              aria-invalid={Boolean(fieldErrors.parameters)}
              onChange={(event) => {
                const value = Number(event.target.value) as 1 | 4;
                updateParameters((current) =>
                  current.model_id === 'dalle-mini' ? { ...current, image_count: value } : current,
                );
              }}
            >
              <option value={1}>1</option>
              <option value={4}>4</option>
            </select>
          </div>
        </div>
      ) : null}

      {parameters?.model_id === 'vqgan-clip' ? (
        <div className={styles.paramGrid}>
          <p className={styles.fixedNote}>
            Fixed: {parameters.width}×{parameters.height}, image_count {parameters.image_count}
          </p>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={`${instanceId}-generation-iterations`}>
              Iterations (100–400)
            </label>
            <input
              id={`${instanceId}-generation-iterations`}
              className={styles.input}
              type="number"
              min={100}
              max={400}
              step={1}
              value={parameters.iterations}
              disabled={controlsDisabled}
              aria-invalid={Boolean(fieldErrors.parameters)}
              onChange={(event) => {
                const value = Number(event.target.value);
                updateParameters((current) =>
                  current.model_id === 'vqgan-clip' ? { ...current, iterations: value } : current,
                );
              }}
            />
          </div>
        </div>
      ) : null}

      {parameters?.model_id === 'deepdream' ? (
        <div className={styles.paramGrid}>
          <p className={styles.fixedNote}>
            Fixed: {parameters.width}×{parameters.height}, image_count {parameters.image_count}
          </p>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={`${instanceId}-generation-ipo`}>
              Iterations per octave (5–20)
            </label>
            <input
              id={`${instanceId}-generation-ipo`}
              className={styles.input}
              type="number"
              min={5}
              max={20}
              step={1}
              value={parameters.iterations_per_octave}
              disabled={controlsDisabled}
              aria-invalid={Boolean(fieldErrors.parameters)}
              onChange={(event) => {
                const value = Number(event.target.value);
                updateParameters((current) =>
                  current.model_id === 'deepdream'
                    ? { ...current, iterations_per_octave: value }
                    : current,
                );
              }}
            />
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={`${instanceId}-generation-octaves`}>
              Octaves (1–4)
            </label>
            <input
              id={`${instanceId}-generation-octaves`}
              className={styles.input}
              type="number"
              min={1}
              max={4}
              step={1}
              value={parameters.octaves}
              disabled={controlsDisabled}
              aria-invalid={Boolean(fieldErrors.parameters)}
              onChange={(event) => {
                const value = Number(event.target.value);
                updateParameters((current) =>
                  current.model_id === 'deepdream' ? { ...current, octaves: value } : current,
                );
              }}
            />
          </div>
        </div>
      ) : null}

      {fieldErrors.parameters ? (
        <p className={styles.error} role="alert">
          {fieldErrors.parameters}
        </p>
      ) : null}

      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${instanceId}-generation-seed`}>
          Seed (optional)
        </label>
        <input
          id={`${instanceId}-generation-seed`}
          className={styles.input}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder="Leave empty for a random seed"
          value={seedText}
          disabled={controlsDisabled}
          aria-invalid={Boolean(fieldErrors.seed) || (!seedParsed.ok && seedText.trim() !== '')}
          aria-describedby={`${instanceId}-generation-seed-error`}
          onChange={(event) => {
            setSeedText(event.target.value);
            setFieldErrors((prev) => {
              const next = { ...prev };
              delete next.seed;
              return next;
            });
          }}
        />
        {fieldErrors.seed || (!seedParsed.ok && seedText.trim() !== '') ? (
          <p id={`${instanceId}-generation-seed-error`} className={styles.error} role="alert">
            {fieldErrors.seed ?? (!seedParsed.ok ? seedParsed.message : null)}
          </p>
        ) : (
          <span id={`${instanceId}-generation-seed-error`} className={styles.srOnly} />
        )}
      </div>

      {formError ? (
        <p className={styles.error} role="alert">
          {formError}
        </p>
      ) : null}

      <div className={styles.actions}>
        <button className={styles.submit} type="submit" disabled={!canSubmit}>
          {pending ? 'Submitting…' : 'Create run'}
        </button>
      </div>
    </form>
  );
}

export default GenerationControls;
