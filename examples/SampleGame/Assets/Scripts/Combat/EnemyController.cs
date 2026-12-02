using System;
using UnityEngine;

namespace SampleGame.Combat
{
    /// <summary>
    /// Drives one enemy: health, path, death.
    /// </summary>
    public class EnemyController
    {
        private readonly Health _health;
        private readonly CombatSystem _combat;

        public EnemyController(Health health, CombatSystem combat)
        {
            _health = health;
            _combat = combat;
        }

        public Health Health => _health;

        public void TakeHit(float raw, float armour, float critical)
        {
            _combat.Strike(_health, raw, armour, critical);
        }
    }
}
