using System;
using UnityEngine;

namespace SampleGame.Combat
{
    /// <summary>
    /// Turns an attack into a final number; the only place armour is applied.
    /// </summary>
    public class DamageCalculator
    {
        public float ArmourConstant = 100f;

        /// <summary>Reduces incoming damage by a saturating armour curve.</summary>
        public float Mitigate(float raw, float armour)
        {
            var factor = ArmourConstant / (ArmourConstant + Mathf.Max(0f, armour));
            return Mathf.Max(0f, raw) * factor;
        }

        public float Critical(float raw, float multiplier)
        {
            return raw * Mathf.Max(1f, multiplier);
        }
    }
}
