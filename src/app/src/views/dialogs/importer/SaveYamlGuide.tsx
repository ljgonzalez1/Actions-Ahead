import { useI18n } from '../../../i18n/index.ts';
import { Icon } from '../../ui/Icon.tsx';
import { FORMAT_VERSION } from '@plan/config';

/** A small valid file, as the guide shows it (keys in English, texts in the person's language) */
const EXAMPLE = (title: string) => `format: ${FORMAT_VERSION}\nplan:\n  title: ${title}\n`;

/**
 * REQ_DOC_SAVE_YAML: next to the files and the pasted text, how to save an assistant's answer as
 * tasks.yaml (UTF-8 plain text, without the ``` fences nor explanations), that any name ending in
 * .yaml or .yml works (the content decides), that «tasks.yaml.txt» is accepted (the final .txt is
 * removed), that a downloadable file is attached as it is and that the parts of a plan are attached
 * all together. The Word document says the same. (Plain «.txt» files are taken too, without saying
 * so: shared/core/src/file/names.ts.)
 */
export function SaveYamlGuide({ open = false }: { open?: boolean }) {
  const { m } = useI18n();
  const g = m.areas.flows.guide;
  return (
    <details className="save-guide" open={open}>
      <summary>
        <Icon name="info" />
        <span className="flex-1">{g.title}</span>
        <Icon name="expandMore" className="save-guide-chevron" />
      </summary>
      <div className="stack-sm save-guide-body">
        <p>{g.intro}</p>
        <section aria-labelledby="guide-file">
          <h4 id="guide-file" className="save-guide-h">
            <Icon name="download" />
            {g.fileTitle}
          </h4>
          <p>{g.fileText}</p>
        </section>
        <section aria-labelledby="guide-text">
          <h4 id="guide-text" className="save-guide-h">
            <Icon name="clipboard" />
            {g.textTitle}
          </h4>
          <ol className="steps-list">
            {g.textSteps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
          <p className="note">{g.exampleLabel}</p>
          <pre className="pre save-guide-example" aria-label={g.exampleLabel}>
            {EXAMPLE(g.exampleTitle)}
          </pre>
        </section>
        <section aria-labelledby="guide-names">
          <h4 id="guide-names" className="save-guide-h">
            <Icon name="description" />
            {g.namesTitle}
          </h4>
          <ul className="save-guide-names">
            <li>
              <code>tasks.yaml</code> <span className="note">{g.nameOk}</span>
            </li>
            <li>
              <code>tasks.yaml.txt</code> → <code>tasks.yaml</code> <span className="note">{g.nameTxt}</span>
            </li>
            <li>
              <code>moving.part1.yaml</code>, <code>moving.part2.yaml</code> <span className="note">{g.nameParts}</span>
            </li>
            <li>
              <code>tasks.docx</code> <span className="note">{g.nameRefused}</span>
            </li>
          </ul>
          <p className="note">{g.paste}</p>
        </section>
      </div>
    </details>
  );
}
