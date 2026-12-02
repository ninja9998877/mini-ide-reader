using System;
using UnityEngine;

namespace SampleGame.Combat
{
    /// <summary>
    /// Hit points with an event other systems listen to.
    /// </summary>
    public class Health
    {
        public float Max { get; private set; } = 100f;
        public float Current { get; private set; } = 100f;
        public bool IsDead => Current <= 0f;

        public event Action<float> Changed;

        public void Reset(float max)
        {
            Max = max;
            Current = max;
            Changed?.Invoke(Current);
        }

        public void Apply(float amount)
        {
            var before = Current;
            Current = Mathf.Clamp(Current + amount, 0f, Max);
            if (!Mathf.Approximately(before, Current))
            {
                Changed?.Invoke(Current);
            }
        }
    }
}
