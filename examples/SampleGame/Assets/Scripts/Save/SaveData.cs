using System;
using UnityEngine;

namespace SampleGame.Save
{
    /// <summary>
    /// Serialisable snapshot of one run.
    /// </summary>
    public class SaveData
    {
        public int Slot;
        public int Wave;
        public float PlayTime;
        public List<string> Inventory = new List<string>();

        public bool IsEmpty => Wave == 0 && PlayTime <= 0f;
    }
}
