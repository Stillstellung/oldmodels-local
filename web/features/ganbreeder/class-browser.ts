import labels from '../biggan/imagenet-labels.json' with {type:'json'};
import type {ClassGene} from './genetics';

const isDog = (id: number) => id >= 151 && id <= 268;
const isCat = (id: number) => id >= 281 && id <= 293;
const isBird = (id: number) => (id >= 7 && id <= 24) || (id >= 80 && id <= 100) || (id >= 127 && id <= 146);

// Browsing groups for the original, fixed ImageNet-1k index. Every class is
// included in All; these labels do not imply additional model checkpoints.
function category(id: number) {
  if (id < 398) return 'animals';
  if (id >= 981 && id <= 983) return 'people';
  if ((id >= 970 && id <= 980 && id !== 971) || id >= 984 && id <= 998 || id === 958) return 'nature';
  if (id >= 924 && id <= 969 && id !== 968) return 'food';
  return 'objects';
}
export const CLASS_GROUPS = [
  {id:'all', label:'All 1,000'}, {id:'animals', label:'Animals'},
  {id:'dogs', label:'Dogs'}, {id:'cats', label:'Cats'}, {id:'birds', label:'Birds'},
  {id:'nature', label:'Nature'}, {id:'food', label:'Food'},
  {id:'objects', label:'Objects'}, {id:'people', label:'People'},
] as const;
export type ClassGroup = typeof CLASS_GROUPS[number]['id'] | 'selected';
export const IMAGE_CLASSES = labels.map((label, id) => {
  const group = category(id);
  const aliases = [group, isDog(id) ? 'dog dogs puppy canine' : '', isCat(id) ? 'cat cats feline' : '', isBird(id) ? 'bird birds' : '', id >= 991 && id <= 997 ? 'mushroom mushrooms fungus fungi' : ''];
  return {id, label, group, search: `${label} ${aliases.join(' ')}`.toLowerCase()};
}).sort((a, b) => a.label.localeCompare(b.label, 'en') || a.id - b.id);

export function findClasses(search: string, group: ClassGroup, selected: ReadonlySet<number>) {
  const words = search.trim().toLowerCase().replace(/[-_]/g, ' ').split(/\s+/).filter(Boolean);
  return IMAGE_CLASSES.filter(item => {
    const inGroup = group === 'all' || group === 'selected' && selected.has(item.id) || item.group === group ||
      group === 'dogs' && isDog(item.id) || group === 'cats' && isCat(item.id) || group === 'birds' && isBird(item.id);
    const searchable = item.search.replace(/[-_]/g, ' ');
    return inGroup && words.every(word => searchable.includes(word) || String(item.id) === word.replace(/^#/, ''));
  });
}

export function normalizeClassMix(genes: ClassGene[]): ClassGene[] {
  const total = genes.reduce((sum, gene) => sum + gene.weight, 0);
  return genes.map(gene => ({...gene, weight: total > 0 ? gene.weight / total * 100 : 100 / genes.length}));
}
export function toggleClass(genes: ClassGene[], id: number): ClassGene[] {
  if (genes.some(gene => gene.class_id === id)) return normalizeClassMix(genes.filter(gene => gene.class_id !== id));
  const share = 100 / (genes.length + 1);
  return [...normalizeClassMix(genes).map(gene => ({...gene, weight: gene.weight * (100 - share) / 100})), {class_id:id, weight:share}];
}
export function setClassShare(genes: ClassGene[], id: number, percent: number): ClassGene[] {
  if (!genes.some(gene => gene.class_id === id) || !Number.isFinite(percent)) return genes;
  const value = Math.max(0, Math.min(100, percent));
  if (genes.length === 1) return [{...genes[0], weight:100}];
  const others = normalizeClassMix(genes.filter(gene => gene.class_id !== id));
  return genes.map(gene => ({...gene, weight: gene.class_id === id ? value : others.find(other => other.class_id === gene.class_id)!.weight * (100 - value) / 100}));
}
