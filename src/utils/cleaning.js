import { Factors, SetName, Slot } from '../assets/ItemAux';
import { Optimizer } from '../Optimizer';

// Exclude UI placeholders, early-hard-capping resource speeds, and negative-exponent
// cap-speed priorities (whose -1 cap exponent contradicts +cap priorities).
const EXCLUDED_FACTORS = [
    'NONE',
    'DELETE',
    'INSERT',
    'ENERGY_SPEED',
    'MAGIC_SPEED',
    'ECAPSPEED',
    'MCAPSPEED',
    'XCAPSPEED'
];

const SEAL_OF_THE_EXILE_ID = 335;
const LONELY_FLUBBER_ID = 120;
const FINAL_PENDANT_ID = 504;
const FINAL_LOOTY_ID = 505;

const SLOT_NAMES = Object.getOwnPropertyNames(Slot)
    .map((key) => Slot[key][0])
    .filter((name) => name !== 'other');

/**
 * How many items of a given slot can be worn at the same time. Weapons get a
 * second slot when offhand is enabled, and accessories scale with the number of
 * accessory slots, so an item is only redundant once more items beat it than
 * there are slots to wear them in.
 */
export function getSlotCapacities(state) {
    const capacities = {};
    SLOT_NAMES.forEach((slotName) => {
        capacities[slotName] = 1;
    });

    if (state.offhand > 0) {
        capacities.weapon = 2;
    }

    const accessorySlots = state.equip && Array.isArray(state.equip.accessory)
        ? state.equip.accessory.length
        : 0;
    if (accessorySlots > 0) {
        capacities.accessory = accessorySlots;
    }

    return capacities;
}

function relevantFactorNames() {
    return Object.keys(Factors).filter((name) => {
        if (EXCLUDED_FACTORS.includes(name)) return false;
        const factor = Factors[name];
        return factor && Array.isArray(factor[1]) && factor[1].length > 0;
    });
}

function relevantStatNames(factorNames) {
    const stats = new Set();
    factorNames.forEach((name) => {
        (Factors[name]?.[1] || []).forEach((stat) => stats.add(stat));
    });
    return Array.from(stats);
}

/**
 * Items required for game progression or permanent set/heart bonuses that
 * should never be recommended for selling.
 */
export function isProtectedProgressionItem(item) {
    if (!item) return false;
    if (item.id === SEAL_OF_THE_EXILE_ID || item.id === LONELY_FLUBBER_ID) return true;

    const zoneName = Array.isArray(item.zone) ? item.zone[0] : null;
    if (zoneName === SetName.FOREST_PENDANT[0] && item.id !== FINAL_PENDANT_ID) return true;
    if (zoneName === SetName.LOOTY[0] && item.id !== FINAL_LOOTY_ID) return true;
    if (zoneName === SetName.HEART[0] && (item.level ?? 100) < 100) return true;

    return false;
}

/**
 * Returns a copy of `item` scaled to Lv 100 without mutating the original
 * item, so newly dropped low-level gear is judged by its full Lv 100 potential.
 */
function normalizeItemToMaxLevel(item) {
    if (!item || item.level === 100) return item;

    const currentLevel = typeof item.level === 'number' ? item.level : 100;
    const scale = 2 / (1 + currentLevel / 100);
    const normalized = { ...item, level: 100 };

    (item.statnames || []).forEach((stat) => {
        if (item.base && typeof item.base[stat] === 'number') {
            normalized[stat] = item.base[stat] * 2;
        } else if (typeof item[stat] === 'number') {
            normalized[stat] = item[stat] * scale;
        }
    });

    return normalized;
}

function buildMaxLevelItemData(itemdata, ownedIds) {
    const maxItemData = { ...itemdata };
    ownedIds.forEach((id) => {
        if (itemdata[id]) {
            maxItemData[id] = normalizeItemToMaxLevel(itemdata[id]);
        }
    });
    return maxItemData;
}

/**
 * @return {number[]} deduplicated ids of items the user actually owns,
 * excluding empty slots, `other` slots, and internal cube/base items (id >= 10000).
 */
export function getOwnedIds(state) {
    const itemdata = state.itemdata || {};
    const seen = new Set();
    const result = [];

    (state.ownedItemIds || []).forEach((id) => {
        if (seen.has(id)) return;
        const item = itemdata[id];
        if (!item || item.empty || id >= 10000) return;
        if (item.slot?.[0] === 'other') return;
        seen.add(id);
        result.push(id);
    });

    return result;
}

/**
 * Every id that is worth keeping: equipped items, items stored in saved
 * loadouts, protected progression items, and every owned item sitting on the
 * Pareto frontier of any relevant priority (evaluated at Lv 100 potential).
 *
 * Owned items are ranked on their own merits, regardless of the current zone,
 * titan version, looty, pendant, or disable settings.
 */
export function computeUsedSet(state, ownedIds, onProgress, maxItemData = null) {
    const itemdata = state.itemdata || {};
    const used = new Set();

    SLOT_NAMES.forEach((slotName) => {
        const ids = (state.equip || {})[slotName];
        if (!Array.isArray(ids)) return;
        ids.forEach((id) => {
            if (id < 10000 && itemdata[id]) used.add(id);
        });
    });

    (state.savedequip || []).forEach((save) => {
        SLOT_NAMES.forEach((slotName) => {
            const ids = save[slotName];
            if (!Array.isArray(ids)) return;
            ids.forEach((id) => {
                if (typeof id === 'number' && id < 10000 && itemdata[id]) used.add(id);
            });
        });
    });

    ownedIds.forEach((id) => {
        if (isProtectedProgressionItem(itemdata[id])) {
            used.add(id);
        }
    });

    const normalizedData = maxItemData || buildMaxLevelItemData(itemdata, ownedIds);
    const optimizer = new Optimizer({ ...state, itemdata: normalizedData });
    const ownedSet = new Set(ownedIds);
    const capacities = getSlotCapacities(state);
    const factorNames = relevantFactorNames();

    if (onProgress) onProgress(0, factorNames.length, null);

    factorNames.forEach((factorName, index) => {
        optimizer.factors = Factors[factorName];

        SLOT_NAMES.forEach((slotName) => {
            const itemsInSlot = ownedIds
                .filter((id) => normalizedData[id]
                    && normalizedData[id].slot?.[0] === slotName
                    && Array.isArray(normalizedData[id].zone))
                .map((id) => normalizedData[id]);

            if (itemsInSlot.length === 0) return;

            const cutoff = Math.max(1, capacities[slotName] || 1);
            optimizer.pareto(itemsInSlot, cutoff).forEach((item) => {
                if (item && !item.empty && item.id < 10000 && ownedSet.has(item.id)) used.add(item.id);
            });
        });

        if (onProgress) onProgress(index + 1, factorNames.length, Factors[factorName][0]);
    });

    return used;
}

const strictlyDominatesRecord = (peer, item) => {
    let strictlyBetter = false;
    for (let k = 0; k < item.present.length; k++) {
        if (item.present[k]) {
            if (!peer.present[k] || peer.values[k] < item.values[k]) return false;
            if (peer.values[k] > item.values[k]) strictlyBetter = true;
        } else if (peer.present[k]) {
            strictlyBetter = true;
        }
    }
    return strictlyBetter;
};

/**
 * For every owned item, the ids of same-slot items that are at least as good on
 * every relevant stat (evaluated at Lv 100 potential) and strictly better on at
 * least one. An item that is the only source of a relevant stat is never marked
 * dominated by something missing that stat.
 */
export function findSafeDominators(state, ownedIds, maxItemData = null) {
    const itemdata = state.itemdata || {};
    const normalizedData = maxItemData || buildMaxLevelItemData(itemdata, ownedIds);
    const relevantStats = relevantStatNames(relevantFactorNames());
    const statCount = relevantStats.length;

    const bySlot = new Map();
    const seen = new Set();

    ownedIds.forEach((id) => {
        if (seen.has(id)) return;
        const item = normalizedData[id];
        if (!item) return;
        seen.add(id);

        const slotName = item.slot[0];
        const statSet = new Set(item.statnames || []);
        const present = new Array(statCount);
        const values = new Array(statCount);
        for (let k = 0; k < statCount; k++) {
            const stat = relevantStats[k];
            if (statSet.has(stat)) {
                present[k] = true;
                values[k] = typeof item[stat] === 'number' ? item[stat] : 0;
            } else {
                present[k] = false;
                values[k] = 0;
            }
        }

        const record = { id, slot: slotName, present, values };
        if (!bySlot.has(slotName)) bySlot.set(slotName, []);
        bySlot.get(slotName).push(record);
    });

    const dominators = new Map();
    bySlot.forEach((records) => {
        for (let i = 0; i < records.length; i++) {
            const item = records[i];
            const safe = [];
            for (let j = 0; j < records.length; j++) {
                if (i === j) continue;
                const peer = records[j];
                if (strictlyDominatesRecord(peer, item)) {
                    safe.push(peer.id);
                }
            }
            dominators.set(item.id, safe);
        }
    });

    ownedIds.forEach((id) => {
        if (!dominators.has(id)) dominators.set(id, []);
    });

    return dominators;
}

/**
 * Pure categorization of owned items against an already computed `usedSet` and
 * the safe-domination map. Returns the items that never show up anywhere
 * (`unused`) and the items that do show up but can be replaced by enough other
 * owned items in the same slot to run out of slots for them (`replaceable`).
 *
 * `capacities` maps a slot name to how many of that slot can be worn at once.
 * `dominators` maps an item id to the same-slot items that beat it across all
 * relevant stats, so a replacement is only ever named when it is genuinely better.
 */
export function categorizeItems({ ownedIds, usedSet, itemdata, zone, capacities = {}, dominators = new Map() }) {
    const unused = [];
    const replaceable = [];

    ownedIds.forEach((id) => {
        const item = itemdata[id];
        if (!item) return;

        const protectedItem = isProtectedProgressionItem(item);
        const safe = dominators.get(id) || [];
        const capacity = Math.max(1, capacities[item.slot[0]] || 1);
        const redundant = !protectedItem && safe.length >= capacity;
        const replacement = redundant
            ? (safe.find((peerId) => usedSet.has(peerId)) ?? safe[0])
            : null;
        const base = {
            id,
            slot: item.slot[0],
            level: item.level,
            zone: item.zone ? item.zone[1] : null,
            disabled: !!item.disable,
            unmaxed: typeof item.level === 'number' && item.level < 100
        };

        if (usedSet.has(id) || protectedItem) {
            if (redundant) {
                replaceable.push({ ...base, bestOwnedId: replacement });
            }
            return;
        }

        unused.push({
            ...base,
            dominatedBy: replacement,
            outdatedZone: typeof base.zone === 'number' && typeof zone === 'number' && base.zone < zone
        });
    });

    return { unused, replaceable };
}

export function buildCleaningReport(state, onProgress) {
    const capacities = getSlotCapacities(state);
    const report = {
        needsSave: false,
        generatedAt: Date.now(),
        zone: state.zone,
        offhand: state.offhand || 0,
        accslots: capacities.accessory || 0,
        ownedCount: 0,
        usedCount: 0,
        unusedCount: 0,
        replaceableCount: 0,
        unused: [],
        replaceable: [],
        usedIds: []
    };

    const ownedIds = getOwnedIds(state);
    if (ownedIds.length === 0) {
        report.needsSave = true;
        return report;
    }

    const itemdata = state.itemdata || {};
    const maxItemData = buildMaxLevelItemData(itemdata, ownedIds);
    const usedSet = computeUsedSet(state, ownedIds, onProgress, maxItemData);
    const dominators = findSafeDominators(state, ownedIds, maxItemData);
    const { unused, replaceable } = categorizeItems({
        ownedIds,
        usedSet,
        itemdata,
        zone: state.zone,
        capacities,
        dominators
    });

    report.ownedCount = ownedIds.length;
    report.usedCount = ownedIds.reduce((count, id) => (usedSet.has(id) ? count + 1 : count), 0);
    report.unused = unused;
    report.replaceable = replaceable;
    report.unusedCount = unused.length;
    report.replaceableCount = replaceable.length;
    report.usedIds = Array.from(usedSet);

    return report;
}
