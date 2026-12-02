using System;
using UnityEngine;

namespace SampleGame.Core
{
    /// <summary>
    /// Frame-driven timers and delays.
    /// </summary>
    public class TimerService
    {
        private readonly List<Timer> _timers = new List<Timer>();

        public Timer After(float seconds, Action callback)
        {
            var timer = new Timer(seconds, callback);
            _timers.Add(timer);
            return timer;
        }

        public void Tick(float deltaTime)
        {
            for (var i = _timers.Count - 1; i >= 0; i--)
            {
                if (_timers[i].Tick(deltaTime))
                {
                    _timers.RemoveAt(i);
                }
            }
        }
    }
}
