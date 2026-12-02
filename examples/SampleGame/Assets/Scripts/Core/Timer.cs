using System;
using UnityEngine;

namespace SampleGame.Core
{
    /// <summary>
    /// A single delayed callback.
    /// </summary>
    public class Timer
    {
        private float _remaining;
        private readonly Action _callback;

        public Timer(float seconds, Action callback)
        {
            _remaining = seconds;
            _callback = callback;
        }

        public bool Tick(float deltaTime)
        {
            _remaining -= deltaTime;
            if (_remaining > 0f)
            {
                return false;
            }

            _callback?.Invoke();
            return true;
        }
    }
}
