using System;
using UnityEngine;

namespace SampleGame.UI
{
    /// <summary>
    /// A grid of slots; the model lives in SaveData.
    /// </summary>
    public class InventoryPanel
    {
        private readonly List<string> _slots = new List<string>();

        public int Capacity = 24;

        public bool TryAdd(string itemId)
        {
            if (_slots.Count >= Capacity)
            {
                return false;
            }

            _slots.Add(itemId);
            return true;
        }

        public bool TryRemove(string itemId)
        {
            return _slots.Remove(itemId);
        }

        public IReadOnlyList<string> Slots => _slots;
    }
}
