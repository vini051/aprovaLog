import { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Search } from 'lucide-react';
import type { ExamTopic, Topic } from '../types/domain';
import { normalizeCanonicalName } from '../domain/syllabusParser';

interface TopicTreeSelectorProps {
  topics: readonly Topic[];
  examTopics?: readonly ExamTopic[];
  selectedTopicIds: readonly string[];
  onChange: (nextIds: string[]) => void;
  maxHeightClass?: string;
}

interface TreeNode {
  topic: Topic;
  syllabusCode: string | null;
  children: TreeNode[];
}

export function buildTopicTree(
  topics: readonly Topic[],
  examTopics?: readonly ExamTopic[],
): TreeNode[] {
  const codeByTopicId = new Map<string, string | null>();
  if (examTopics) {
    for (const et of examTopics) {
      if (et.deleted_at === null) {
        codeByTopicId.set(et.topic_id, et.syllabus_code);
      }
    }
  }

  const active = topics.filter((t) => t.deleted_at === null);
  const byParent = new Map<string | null, Topic[]>();
  const existingIds = new Set(active.map((t) => t.id));

  for (const t of active) {
    const parentKey =
      t.parent_topic_id && existingIds.has(t.parent_topic_id) ? t.parent_topic_id : null;
    const list = byParent.get(parentKey) ?? [];
    list.push(t);
    byParent.set(parentKey, list);
  }

  const sortTopics = (list: Topic[]) =>
    [...list].sort(
      (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'pt-BR'),
    );

  const buildNodes = (parentId: string | null): TreeNode[] => {
    const children = sortTopics(byParent.get(parentId) ?? []);
    return children.map((topic) => ({
      topic,
      syllabusCode: codeByTopicId.get(topic.id) ?? null,
      children: buildNodes(topic.id),
    }));
  };

  return buildNodes(null);
}

export function TopicTreeSelector({
  topics,
  examTopics,
  selectedTopicIds,
  onChange,
  maxHeightClass = 'max-h-56',
}: TopicTreeSelectorProps) {
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const selectedSet = useMemo(() => new Set(selectedTopicIds), [selectedTopicIds]);
  const tree = useMemo(() => buildTopicTree(topics, examTopics), [topics, examTopics]);
  const normQuery = useMemo(() => normalizeCanonicalName(search), [search]);

  const filteredTree = useMemo(() => {
    if (!normQuery) return tree;
    const filterNodes = (nodes: TreeNode[]): TreeNode[] => {
      const kept: TreeNode[] = [];
      for (const node of nodes) {
        const matchedChildren = filterNodes(node.children);
        const matchesSelf =
          normalizeCanonicalName(node.topic.name).includes(normQuery) ||
          (node.syllabusCode !== null && node.syllabusCode.toLowerCase().includes(normQuery));
        if (matchesSelf || matchedChildren.length > 0) {
          kept.push({
            ...node,
            children: matchedChildren,
          });
        }
      }
      return kept;
    };
    return filterNodes(tree);
  }, [tree, normQuery]);

  const toggleTopic = (topicId: string) => {
    if (selectedSet.has(topicId)) {
      onChange(selectedTopicIds.filter((id) => id !== topicId));
    } else {
      onChange([...selectedTopicIds, topicId]);
    }
  };

  const renderNodes = (nodes: TreeNode[], depth: number) =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isCollapsed = Boolean(collapsed[node.topic.id]) && !normQuery;
      const isSelected = selectedSet.has(node.topic.id);

      return (
        <div key={node.topic.id}>
          <div
            className={`flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs transition ${
              isSelected ? 'bg-emerald-500/12 text-emerald-200' : 'text-zinc-300 hover:bg-zinc-800/70'
            }`}
            style={{ paddingLeft: `${depth * 16 + 8}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                onClick={() =>
                  setCollapsed((prev) => ({ ...prev, [node.topic.id]: !prev[node.topic.id] }))
                }
                aria-label={isCollapsed ? 'Expandir subassuntos' : 'Recolher subassuntos'}
                className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              >
                {isCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <span className="inline-block w-4 shrink-0" />
            )}

            <button
              type="button"
              onClick={() => toggleTopic(node.topic.id)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              <span
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                  isSelected
                    ? 'border-emerald-500 bg-emerald-500 text-zinc-950'
                    : 'border-zinc-700 bg-zinc-950'
                }`}
              >
                {isSelected && <Check className="h-3 w-3 stroke-[3]" />}
              </span>

              {node.syllabusCode && (
                <span className="font-mono-tabular shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
                  {node.syllabusCode}
                </span>
              )}
              <span className="truncate">{node.topic.name}</span>
            </button>
          </div>
          {hasChildren && !isCollapsed && renderNodes(node.children, depth + 1)}
        </div>
      );
    });

  if (topics.filter((t) => t.deleted_at === null).length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/60 px-3 py-4 text-center text-xs text-zinc-500">
        Nenhum assunto cadastrado nesta disciplina ainda. Você pode registrar a sessão no nível da disciplina ou cadastrar assuntos em Editais & Matérias.
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950/70">
      <div className="flex items-center gap-2 border-b border-zinc-800/80 px-2.5 py-2">
        <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filtrar assuntos..."
          className="w-full bg-transparent text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none"
        />
        {selectedTopicIds.length > 0 && (
          <button
            type="button"
            onClick={() => onChange([])}
            className="shrink-0 text-[11px] font-medium text-zinc-400 hover:text-zinc-200"
          >
            Limpar ({selectedTopicIds.length})
          </button>
        )}
      </div>
      <div className={`${maxHeightClass} overflow-y-auto p-1.5`}>
        {filteredTree.length === 0 ? (
          <p className="py-4 text-center text-xs text-zinc-500">Nenhum assunto encontrado.</p>
        ) : (
          renderNodes(filteredTree, 0)
        )}
      </div>
    </div>
  );
}
