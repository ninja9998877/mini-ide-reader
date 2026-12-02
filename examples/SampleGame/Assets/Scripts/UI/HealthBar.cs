using System;
using UnityEngine;

namespace SampleGame.UI
{
    /// <summary>
    /// Binds a Health to a fill image and a label.
    /// </summary>
    public class HealthBar
    {
        private Health _health;
        private float _shown = 1f;

        public void Bind(Health health)
        {
            if (_health != null)
            {
                _health.Changed -= OnChanged;
            }

            _health = health;
            if (_health != null)
            {
                _health.Changed += OnChanged;
                OnChanged(_health.Current);
            }
        }

        private void OnChanged(float current)
        {
            _shown = _health != null && _health.Max > 0f ? current / _health.Max : 0f;
        }

        public float Shown => _shown;
    }
}
