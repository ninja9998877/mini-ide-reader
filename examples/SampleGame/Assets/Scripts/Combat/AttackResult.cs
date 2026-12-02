using System;
using UnityEngine;

namespace SampleGame.Combat
{
    /// <summary>
    /// What one hit produced; readonly so listeners cannot rewrite history.
    /// </summary>
    public class AttackResult
    {
        public float Damage { get; }
        public bool WasCritical { get; }
        public Health Target { get; }

        public AttackResult(float damage, bool wasCritical, Health target)
        {
            Damage = damage;
            WasCritical = wasCritical;
            Target = target;
        }
    }
}
