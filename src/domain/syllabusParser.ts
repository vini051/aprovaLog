import type { Subject, Topic } from '../types/domain';

export type SyllabusImportMode = 'indented' | 'delimited';

export interface ParsedTopicNode {
  tempId: string;
  name: string;
  normalizedName: string;
  syllabusCode: string | null;
  existingTopicId: string | null;
  isNew: boolean;
  depth: number;
  children: ParsedTopicNode[];
}

export interface ParsedSubjectNode {
  tempId: string;
  name: string;
  normalizedName: string;
  existingSubjectId: string | null;
  isNew: boolean;
  topics: ParsedTopicNode[];
}

export interface ParsedSyllabusResult {
  subjects: ParsedSubjectNode[];
  stats: {
    newSubjects: number;
    existingSubjects: number;
    newTopics: number;
    existingTopics: number;
    totalTopics: number;
  };
  warnings: string[];
}

export interface ParseSyllabusOptions {
  mode: SyllabusImportMode;
  targetSubjectId?: string | null;
  existingSubjects: readonly Subject[];
  existingTopics: readonly Topic[];
}

/**
 * Case-insensitive, accent-insensitive canonical normalization for deduplication.
 */
export function normalizeCanonicalName(value: string): string {
  return value
    .replace(/\uFEFF/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts optional leading numeric syllabus code such as "1.2.1 Licitações" or "2. - Contratos".
 */
export function extractSyllabusCodeAndName(rawSegment: string): {
  syllabusCode: string | null;
  name: string;
} {
  const cleaned = rawSegment
    .replace(/\uFEFF/g, '')
    .trim()
    .replace(/^[-*•]+\s+/, '')
    .trim();
  if (!cleaned) {
    return { syllabusCode: null, name: '' };
  }
  const match = cleaned.match(/^(\d+(?:\.\d+)*)(?:\.?\s*[-–—:)]\s*|\.\s+|\s+)(.+)$/);

  if (match) {
    const code = match[1].replace(/\.$/, '');
    const rest = match[2].trim();
    if (rest.length > 0) {
      return { syllabusCode: code, name: rest };
    }
  }

  return { syllabusCode: null, name: cleaned };
}

function splitCsvRow(line: string, delimiter: string): string[] {
  if (delimiter === '>' || delimiter === '\t') {
    return line.split(delimiter).map((part) => part.trim());
  }

  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function detectDelimiter(lines: readonly string[]): string {
  for (const line of lines) {
    if (line.includes('>')) return '>';
  }
  for (const line of lines) {
    if (line.includes('\t')) return '\t';
  }
  for (const line of lines) {
    if (line.includes(';')) return ';';
  }
  return ',';
}

function isHeaderRow(segments: readonly string[]): boolean {
  if (segments.length === 0) return false;
  const first = normalizeCanonicalName(segments[0]);
  const second = segments[1] ? normalizeCanonicalName(segments[1]) : '';
  return (
    (first === 'disciplina' || first === 'materia' || first === 'subject') &&
    (second === '' ||
      second === 'assunto' ||
      second === 'topico' ||
      second === 'topic' ||
      second === 'subassunto')
  );
}

interface InternalTopicBuilder {
  tempId: string;
  name: string;
  normalizedName: string;
  syllabusCode: string | null;
  existingTopicId: string | null;
  isNew: boolean;
  depth: number;
  children: InternalTopicBuilder[];
  childByKey: Map<string, InternalTopicBuilder>;
}

interface InternalSubjectBuilder {
  tempId: string;
  name: string;
  normalizedName: string;
  existingSubjectId: string | null;
  isNew: boolean;
  topics: InternalTopicBuilder[];
  rootTopicByKey: Map<string, InternalTopicBuilder>;
}

function measureLeadingIndentUnits(line: string, spaceUnit: number): number {
  let spaces = 0;
  let tabs = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '\t') {
      tabs += 1;
    } else if (line[i] === ' ') {
      spaces += 1;
    } else {
      break;
    }
  }
  return tabs + Math.floor(spaces / spaceUnit);
}

function detectSpaceIndentUnit(rawLines: readonly string[]): number {
  let minPositiveSpaces = Infinity;
  for (const line of rawLines) {
    if (!line.trim()) continue;
    let spaces = 0;
    for (let i = 0; i < line.length; i += 1) {
      if (line[i] === ' ') spaces += 1;
      else if (line[i] === '\t') continue;
      else break;
    }
    if (spaces > 0 && spaces < minPositiveSpaces) {
      minPositiveSpaces = spaces;
    }
  }
  if (!Number.isFinite(minPositiveSpaces)) return 2;
  return Math.max(2, minPositiveSpaces);
}

/**
 * Deterministic bulk syllabus parser (no AI) supporting:
 * 1. Indented / Hierarchical list (2 spaces or TAB per nesting level + automatic syllabus_code extraction).
 * 2. Delimited path / Spreadsheet (`Disciplina > Assunto > Subassunto`, TSV, CSV).
 * Deduplicates case- and accent-insensitively against both existing catalog and pasted duplicates.
 */
export function parseSyllabusText(
  rawText: string,
  options: ParseSyllabusOptions,
): ParsedSyllabusResult {
  const warnings: string[] = [];
  const activeSubjects = options.existingSubjects.filter((s) => s.deleted_at === null);
  const activeTopics = options.existingTopics.filter((t) => t.deleted_at === null);

  const existingSubjectByKey = new Map<string, Subject>();
  const existingSubjectById = new Map<string, Subject>();
  for (const subj of activeSubjects) {
    existingSubjectByKey.set(normalizeCanonicalName(subj.name), subj);
    existingSubjectById.set(subj.id, subj);
  }

  // Map: `${subjectId}::${parentTopicId ?? 'ROOT'}::${normalizedName}` -> Topic
  const existingTopicLookup = new Map<string, Topic>();
  for (const topic of activeTopics) {
    const key = `${topic.subject_id}::${topic.parent_topic_id ?? 'ROOT'}::${normalizeCanonicalName(topic.name)}`;
    existingTopicLookup.set(key, topic);
  }

  let seq = 0;
  const nextTempId = (prefix: string) => `${prefix}_${++seq}`;

  const subjectBuilders: InternalSubjectBuilder[] = [];
  const subjectBuilderByKey = new Map<string, InternalSubjectBuilder>();

  const getOrCreateSubject = (name: string, forcedExisting?: Subject | null): InternalSubjectBuilder => {
    const cleanName = forcedExisting ? forcedExisting.name : name.trim();
    const norm = normalizeCanonicalName(cleanName);
    const cached = subjectBuilderByKey.get(norm);
    if (cached) return cached;

    const existing = forcedExisting ?? existingSubjectByKey.get(norm) ?? null;
    const builder: InternalSubjectBuilder = {
      tempId: nextTempId('subj'),
      name: existing ? existing.name : cleanName,
      normalizedName: norm,
      existingSubjectId: existing ? existing.id : null,
      isNew: existing === null,
      topics: [],
      rootTopicByKey: new Map(),
    };
    subjectBuilders.push(builder);
    subjectBuilderByKey.set(norm, builder);
    return builder;
  };

  const getOrCreateTopic = (
    subject: InternalSubjectBuilder,
    parent: InternalTopicBuilder | null,
    name: string,
    syllabusCode: string | null,
    depth: number,
  ): InternalTopicBuilder => {
    const norm = normalizeCanonicalName(name);
    const siblingMap = parent ? parent.childByKey : subject.rootTopicByKey;
    const cached = siblingMap.get(norm);
    if (cached) {
      if (!cached.syllabusCode && syllabusCode) {
        cached.syllabusCode = syllabusCode;
      }
      return cached;
    }

    let matchedTopic: Topic | null = null;
    if (subject.existingSubjectId) {
      if (parent === null) {
        matchedTopic =
          existingTopicLookup.get(`${subject.existingSubjectId}::ROOT::${norm}`) ?? null;
      } else if (parent.existingTopicId) {
        matchedTopic =
          existingTopicLookup.get(
            `${subject.existingSubjectId}::${parent.existingTopicId}::${norm}`,
          ) ?? null;
      }
    }

    const node: InternalTopicBuilder = {
      tempId: nextTempId('topic'),
      name: matchedTopic ? matchedTopic.name : name.trim(),
      normalizedName: norm,
      syllabusCode,
      existingTopicId: matchedTopic ? matchedTopic.id : null,
      isNew: matchedTopic === null,
      depth,
      children: [],
      childByKey: new Map(),
    };

    if (parent) {
      parent.children.push(node);
      parent.childByKey.set(norm, node);
    } else {
      subject.topics.push(node);
      subject.rootTopicByKey.set(norm, node);
    }

    return node;
  };

  const safeRawText = typeof rawText === 'string' ? rawText : '';
  const cleanedText = safeRawText.replace(/^\uFEFF/, '');
  const rawLines = cleanedText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const nonEmptyLines = rawLines
    .map((l) => l.replace(/\uFEFF/g, ''))
    .filter((l) => l.trim().length > 0);

  if (nonEmptyLines.length === 0) {
    return {
      subjects: [],
      stats: {
        newSubjects: 0,
        existingSubjects: 0,
        newTopics: 0,
        existingTopics: 0,
        totalTopics: 0,
      },
      warnings,
    };
  }

  const MAX_WARNINGS = 25;
  let suppressedWarnings = 0;
  const pushWarning = (msg: string) => {
    if (warnings.length < MAX_WARNINGS) {
      warnings.push(msg);
    } else {
      suppressedWarnings += 1;
    }
  };

  const selectedSubject = options.targetSubjectId
    ? existingSubjectById.get(options.targetSubjectId) ?? null
    : null;

  if (options.mode === 'indented') {
    const spaceUnit = detectSpaceIndentUnit(rawLines);
    let currentSubject: InternalSubjectBuilder | null = selectedSubject
      ? getOrCreateSubject(selectedSubject.name, selectedSubject)
      : null;

    // Base indent for the current subject's root topics (auto-detected per subject when !selectedSubject)
    let subjectBaseIndent: number | null = selectedSubject ? 0 : null;

    // Stack of { indentLevel, node } storing original indent level so skipped-level siblings stay siblings
    const stack: Array<{ indentLevel: number; node: InternalTopicBuilder }> = [];
    // Track seen nodes by syllabusCode within current subject to support flat dotted numbering (e.g. 1 / 1.1 / 1.1.1)
    let codeNodeMap = new Map<string, InternalTopicBuilder>();

    for (const rawLineWithBom of rawLines) {
      const rawLine = rawLineWithBom.replace(/\uFEFF/g, '');
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      // Ignore standalone punctuation/markdown markers (e.g., truncated ":" or "###")
      if (trimmed === ':' || /^#+$/.test(trimmed) || /^[-*•]+$/.test(trimmed)) {
        continue;
      }

      const indentLevel = measureLeadingIndentUnits(rawLine, spaceUnit);

      // If no target subject selected, lines at indent 0 without numeric code (or ending with ':' or prefixed with '#')
      // act as subject headers if no subject is set yet or when explicitly marked with '#' / ':'
      if (!selectedSubject) {
        const isExplicitHeader = trimmed.startsWith('#') || trimmed.endsWith(':');
        if (indentLevel === 0 && (isExplicitHeader || currentSubject === null)) {
          const subjectTitle = trimmed.replace(/^#+\s*/, '').replace(/:$/, '').trim();
          if (subjectTitle.length > 0 && normalizeCanonicalName(subjectTitle).length > 0) {
            currentSubject = getOrCreateSubject(subjectTitle);
            subjectBaseIndent = null;
            stack.length = 0;
            codeNodeMap = new Map();
            continue;
          }
        }
      }

      if (!currentSubject) {
        currentSubject = getOrCreateSubject('Geral');
        subjectBaseIndent = 0;
        pushWarning('Nenhuma disciplina detectada; itens agrupados em "Geral".');
      }

      if (subjectBaseIndent === null) {
        subjectBaseIndent = indentLevel;
      }

      const effectiveIndent = Math.max(0, indentLevel - subjectBaseIndent);
      const { syllabusCode, name } = extractSyllabusCodeAndName(trimmed);
      if (!name || normalizeCanonicalName(name).length === 0) continue;

      let parent: InternalTopicBuilder | null = null;
      let resolvedDepth = 0;
      let matchedViaCode = false;

      // Support flat dotted numbering (e.g. "1.2.1 Licitações" under "1.2") when indent is 0
      if (effectiveIndent === 0 && syllabusCode && syllabusCode.includes('.')) {
        const parts = syllabusCode.split('.');
        for (let len = parts.length - 1; len >= 1; len -= 1) {
          const candidateCode = parts.slice(0, len).join('.');
          const foundParent = codeNodeMap.get(candidateCode);
          if (foundParent) {
            parent = foundParent;
            resolvedDepth = foundParent.depth + 1;
            matchedViaCode = true;
            break;
          }
        }
      }

      if (!matchedViaCode) {
        while (stack.length > 0 && stack[stack.length - 1].indentLevel >= effectiveIndent) {
          stack.pop();
        }
        parent = stack.length > 0 ? stack[stack.length - 1].node : null;
        resolvedDepth = parent ? parent.depth + 1 : 0;
      }

      const node = getOrCreateTopic(currentSubject, parent, name, syllabusCode, resolvedDepth);

      // Update stack keeping original effectiveIndent (or resolvedDepth when nested purely by dotted code)
      const stackKey = matchedViaCode ? resolvedDepth : effectiveIndent;
      while (stack.length > 0 && stack[stack.length - 1].indentLevel >= stackKey) {
        stack.pop();
      }
      stack.push({ indentLevel: stackKey, node });

      if (syllabusCode) {
        codeNodeMap.set(syllabusCode, node);
      }
    }
  } else {
    // Delimited / Spreadsheet mode: "Disciplina > Assunto > Subassunto" or TSV/CSV
    const delimiter = detectDelimiter(nonEmptyLines);
    const startIdx = isHeaderRow(splitCsvRow(nonEmptyLines[0], delimiter)) ? 1 : 0;

    for (let i = startIdx; i < nonEmptyLines.length; i += 1) {
      const segments = splitCsvRow(nonEmptyLines[i], delimiter).filter(
        (s) => s.length > 0 && normalizeCanonicalName(s).length > 0,
      );
      if (segments.length === 0) continue;

      let subjectBuilder: InternalSubjectBuilder;
      let topicSegments: string[];

      if (selectedSubject) {
        subjectBuilder = getOrCreateSubject(selectedSubject.name, selectedSubject);
        // If user pasted "Disciplina > Assunto" while that same discipline is already selected, avoid duplicating subject name as a topic
        if (
          segments.length >= 2 &&
          normalizeCanonicalName(segments[0]) === normalizeCanonicalName(selectedSubject.name)
        ) {
          topicSegments = segments.slice(1);
        } else {
          topicSegments = segments;
        }
      } else {
        if (segments.length < 2) {
          pushWarning(
            `Linha ignorada (precisa de Disciplina e ao menos 1 Assunto): "${nonEmptyLines[i].slice(0, 80)}"`,
          );
          continue;
        }
        subjectBuilder = getOrCreateSubject(segments[0]);
        topicSegments = segments.slice(1);
      }

      let parent: InternalTopicBuilder | null = null;
      for (let depth = 0; depth < topicSegments.length; depth += 1) {
        const { syllabusCode, name } = extractSyllabusCodeAndName(topicSegments[depth]);
        if (!name || normalizeCanonicalName(name).length === 0) continue;
        parent = getOrCreateTopic(subjectBuilder, parent, name, syllabusCode, depth);
      }
    }
  }

  if (suppressedWarnings > 0) {
    warnings.push(`... e mais ${suppressedWarnings} aviso(s) omitidos.`);
  }

  let newSubjects = 0;
  let existingSubjects = 0;
  let newTopics = 0;
  let existingTopics = 0;

  // Iterative tree conversion to avoid call-stack overflow on deeply indented inputs
  const finalizeTopicList = (roots: readonly InternalTopicBuilder[]): ParsedTopicNode[] => {
    const result: ParsedTopicNode[] = [];
    const stack: Array<{ source: InternalTopicBuilder; targetList: ParsedTopicNode[] }> = [];

    for (let i = roots.length - 1; i >= 0; i -= 1) {
      stack.push({ source: roots[i], targetList: result });
    }

    while (stack.length > 0) {
      const { source, targetList } = stack.pop()!;
      if (source.isNew) newTopics += 1;
      else existingTopics += 1;

      const finalized: ParsedTopicNode = {
        tempId: source.tempId,
        name: source.name,
        normalizedName: source.normalizedName,
        syllabusCode: source.syllabusCode,
        existingTopicId: source.existingTopicId,
        isNew: source.isNew,
        depth: source.depth,
        children: [],
      };
      targetList.push(finalized);

      for (let i = source.children.length - 1; i >= 0; i -= 1) {
        stack.push({ source: source.children[i], targetList: finalized.children });
      }
    }

    return result;
  };

  const finalizedSubjects: ParsedSubjectNode[] = subjectBuilders.map((sb) => {
    if (sb.isNew) newSubjects += 1;
    else existingSubjects += 1;

    return {
      tempId: sb.tempId,
      name: sb.name,
      normalizedName: sb.normalizedName,
      existingSubjectId: sb.existingSubjectId,
      isNew: sb.isNew,
      topics: finalizeTopicList(sb.topics),
    };
  });

  return {
    subjects: finalizedSubjects,
    stats: {
      newSubjects,
      existingSubjects,
      newTopics,
      existingTopics,
      totalTopics: newTopics + existingTopics,
    },
    warnings,
  };
}
