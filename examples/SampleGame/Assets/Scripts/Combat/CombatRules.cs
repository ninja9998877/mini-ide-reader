using System;
using UnityEngine;

namespace SampleGame.Combat
{
    /// <summary>
    /// Tuning knobs shared by combat code.
    /// </summary>
    public class CombatRules
    {
        public const float MinDamage = 0.5f;
        public const float CriticalThreshold = 1.5f;

        public static bool IsCritical(float multiplier)
        {
            return multiplier > CriticalThreshold;
        }

        public static float Clamp(float damage)
        {
            return Mathf.Max(MinDamage, damage);
        }
    }
}
