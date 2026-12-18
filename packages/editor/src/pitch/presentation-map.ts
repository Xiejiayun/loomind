import { collectPitchSlideSourceTopicIds, richTextToPlainText, type MindmapSheet, type MindmapTopic, type PitchSlideV2 } from "@loomind/core";

export interface StoryTopic {
  id: string;
  title: string;
  children: StoryTopic[];
}

export interface StoryBranch {
  id: string;
  title: string;
  pages: number[];
  topics: StoryTopic[];
}

export function buildStoryMap(sheet: MindmapSheet, slides: readonly PitchSlideV2[], mainLabel: string): StoryBranch[] {
  const visible = new Set<string>();
  const pages = slides.flatMap((slide, index) => {
    if (slide.hidden) return [];
    const sources = collectPitchSlideSourceTopicIds(slide);
    sources.forEach(id => visible.add(id));
    return [{ index, sources }];
  });
  const owners = new Map<string, StoryTopic>();
  const project = (topic: MindmapTopic, owner?: StoryTopic): StoryTopic[] => {
    if (!visible.has(topic.id)) return topic.children.flatMap(child => project(child, owner));
    const node: StoryTopic = { id: topic.id, title: richTextToPlainText(topic.title), children: [] };
    owners.set(topic.id, owner ?? node);
    node.children = topic.children.flatMap(child => project(child, owner ?? node));
    return [node];
  };
  for (const root of [...sheet.rootTopic.children, ...sheet.floatingTopics, ...sheet.summaries.map(summary => summary.topic)]) project(root);
  const branches = new Map<string, StoryBranch>();
  const main: StoryTopic = { id: sheet.rootTopic.id, title: mainLabel, children: [] };
  for (const { index, sources } of pages) {
    const pageOwners = new Set(sources.map(source => owners.get(source)).filter(owner => owner !== undefined));
    if (!pageOwners.size) pageOwners.add(main);
    for (const owner of pageOwners) {
      let branch = branches.get(owner.id);
      if (!branch) {
        branch = { id: owner.id, title: owner.title || mainLabel, pages: [], topics: owner.children };
        branches.set(owner.id, branch);
      }
      branch.pages.push(index);
    }
  }
  return [...branches.values()];
}
