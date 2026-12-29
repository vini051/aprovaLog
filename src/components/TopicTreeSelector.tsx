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
      t.parent_topic_id && t.parent_topic_id !== t.id && existingIds.has(t.parent_topic_id)
        ? t.parent_topic_id
        : null;
    const list = byParent.get(parentKey) ?? [];
    list.push(t);
    byParent.set(parentKey, list);
  }

  const sortTopics = (list: Topic[]) =>
    [...list].sort(
      (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'pt-BR'),
    );

  const builtIds = new Set<string>();

  const buildNodes = (parentId: string | null, pathVisited: Set<string>): TreeNode[] => {
    const children = sortTopics(byParent.get(parentId) ?? []).filter(
      (topic) => !pathVisited.has(topic.id),
    );
    return children.map((topic) => {
      builtIds.add(topic.id);
      const nextVisited = new Set(pathVisited);
      nextVisited.add(topic.id);
      return {
        topic,
        syllabusCode: codeByTopicId.get(topic.id) ?? null,
        children: buildNodes(topic.id, nextVisited),
      };
    });
  };

  const roots = buildNodes(null, new Set());
  for (const topic of sortTopics(active)) {
    if (!builtIds.has(topic.id)) {
      builtIds.add(topic.id);
      const nextVisited = new Set<string>([topic.id]);
      roots.push({
        topic,
        syllabusCode: codeByTopicId.get(topic.id) ?? null,
        children: buildNodes(topic.id, nextVisited),
      });
    }
  }

  return roots;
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
        <div key={node.topic.id} className="min-w-0">
          <div
            className={`flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs transition ${
              isSelected
                ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/12 dark:text-emerald-200'
                : 'text-slate-700 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-zinc-800/70'
            }`}
            style={{ paddingLeft: `${Math.min(depth, 5) * 14 + 8}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                onClick={() =>
                  setCollapsed((prev) => ({ ...prev, [node.topic.id]: !prev[node.topic.id] }))
                }
                aria-label={isCollapsed ? 'Expandir subassuntos' : 'Recolher subassuntos'}
                className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-800 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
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
                    ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500 dark:text-zinc-950'
                    : 'border-slate-300 bg-white dark:border-zinc-700 dark:bg-zinc-950'
                }`}
              >
                {isSelected && <Check className="h-3 w-3 stroke-[3]" />}
              </span>

              {node.syllabusCode && (
                <span className="font-mono-tabular shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-zinc-800 dark:text-zinc-300">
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
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-4 text-center text-xs text-slate-500 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-500">
        Nenhum assunto cadastrado nesta disciplina ainda. Você pode registrar a sessão no nível da disciplina ou cadastrar assuntos em Editais & Matérias.
      </div>
    );
  }

  return (
    <div className="min-w-0 rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-zinc-950/70">
      <div className="flex min-w-0 items-center gap-2 border-b border-slate-200 px-2.5 py-2 dark:border-zinc-800/80">
        <Search className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-zinc-500" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filtrar assuntos..."
          className="min-w-0 w-full bg-transparent text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none dark:text-zinc-200 dark:placeholder:text-zinc-500"
        />
        {selectedTopicIds.length > 0 && (
          <button
            type="button"
            onClick={() => onChange([])}
            className="shrink-0 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200"
          >
            Limpar ({selectedTopicIds.length})
          </button>
        )}
      </div>
      <div className={`${maxHeightClass} overflow-x-hidden overflow-y-auto p-1.5`}>
        {filteredTree.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-500 dark:text-zinc-500">
            Nenhum assunto encontrado.
          </p>
        ) : (
          renderNodes(filteredTree, 0)
        )}
      </div>
    </div>
  );
}
