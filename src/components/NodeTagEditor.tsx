import { useId, useMemo, useState } from 'react';
import AdvancedSettings from './AdvancedSettings';
import {
  availableAutomaticTag,
  editableTag,
  occupiedTags,
  tagOverrideProblem,
} from '../graph/nodeTags';
import type { GraphState, RuleNode, RuleNodeData } from '../graph/types';
import { policyTagEdits } from '../graph/tagRemap';

type Props = {
  graph: GraphState;
  node: RuleNode;
  tag: NonNullable<ReturnType<typeof editableTag>>;
  onUpdate: (id: string, update: Partial<RuleNodeData>) => void;
};

export default function NodeTagEditor(props: Props) {
  return (
    <AdvancedSettings title="Tag">
      <TagInput key={props.tag.value} {...props} />
    </AdvancedSettings>
  );
}

function TagInput({ graph, node, tag, onUpdate }: Props) {
  const [draft, setDraft] = useState(tag.value);
  const [conflict, setConflict] = useState('');
  const id = useId();
  const used = useMemo(
    () => occupiedTags(graph, tag.namespace, node.id),
    [graph, tag.namespace, node.id],
  );
  const automatic = availableAutomaticTag(tag.automatic, used);
  const value = draft.trim();
  const problem = value !== tag.value && tagOverrideProblem(value, automatic, used, tag.maxLength);
  function set(value: string) {
    try {
      if (tag.namespace === 'outbound' && tag.value && !used.has(tag.value))
        policyTagEdits(graph, { previous: tag.value, tag: value, others: used });
      onUpdate(node.id, { settings: tag.settingsFor(value) });
    } catch (error) {
      setConflict(error instanceof Error ? error.message : 'Could not update this tag.');
    }
  }
  return (
    <div className="field">
      <label htmlFor={id}>Xray tag</label>
      <input
        id={id}
        value={draft}
        maxLength={tag.maxLength}
        autoComplete="off"
        aria-invalid={!!(problem || conflict)}
        aria-describedby={id + '-hint'}
        onChange={(event) => {
          setConflict('');
          setDraft(event.target.value);
        }}
      />
      <small className="field-help" id={id + '-hint'}>
        Automatic tag · {automatic}
      </small>
      {(problem || conflict) && (
        <small className="field-message error" role="alert">
          {problem || conflict}
        </small>
      )}
      <div className="action-row field-action-row">
        <button
          type="button"
          className="secondary-button button--small"
          disabled={!!problem || value === tag.value}
          onClick={() => set(value)}
        >
          Set tag
        </button>
        <button
          type="button"
          className="secondary-button button--small"
          disabled={tag.value === automatic && draft === automatic}
          onClick={() => {
            if (tag.value === automatic) {
              setConflict('');
              setDraft(automatic);
            } else set(automatic);
          }}
        >
          Reset to automatic
        </button>
      </div>
    </div>
  );
}
