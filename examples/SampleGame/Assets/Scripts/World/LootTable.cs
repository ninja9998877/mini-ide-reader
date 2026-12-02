using System;
using UnityEngine;

namespace SampleGame.World
{
    /// <summary>
    /// Weighted rolls; no System.Random so runs stay reproducible.
    /// </summary>
    public class LootTable
    {
        private readonly List<LootEntry> _entries = new List<LootEntry>();

        public void Add(string itemId, int weight)
        {
            _entries.Add(new LootEntry { ItemId = itemId, Weight = weight });
        }

        public string Roll(int seed)
        {
            var total = 0;
            foreach (var entry in _entries)
            {
                total += entry.Weight;
            }

            var pick = Mathf.Abs(seed) % Mathf.Max(1, total);
            foreach (var entry in _entries)
            {
                if (pick < entry.Weight)
                {
                    return entry.ItemId;
                }

                pick -= entry.Weight;
            }

            return null;
        }
    }
}
