using System;
using UnityEngine;

namespace SampleGame.Combat
{
    /// <summary>
    /// Applies damage through DamageCalculator and announces each hit.
    /// </summary>
    public class CombatSystem
    {
        private readonly DamageCalculator _calculator;
        private readonly EventBus _bus;

        public CombatSystem(DamageCalculator calculator, EventBus bus)
        {
            _calculator = calculator;
            _bus = bus;
        }

        public AttackResult Strike(Health target, float raw, float armour, float critical)
        {
            var damage = _calculator.Mitigate(raw, armour);
            var isCritical = critical > 1.5f;
            if (isCritical)
            {
                damage = _calculator.Critical(damage, critical);
            }

            target.Apply(-damage);
            var result = new AttackResult(damage, isCritical, target);
            _bus.Publish(result);
            return result;
        }
    }
}
