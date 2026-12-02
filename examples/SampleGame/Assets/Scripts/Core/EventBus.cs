using System;
using UnityEngine;

namespace SampleGame.Core
{
    /// <summary>
    /// Publish/subscribe used by gameplay code instead of direct references.
    /// </summary>
    public class EventBus
    {
        private readonly Dictionary<Type, Action<object>> _handlers =
            new Dictionary<Type, Action<object>>();

        public void Subscribe<T>(Action<T> handler)
        {
            var key = typeof(T);
            _handlers[key] = _handlers.TryGetValue(key, out var existing)
                ? existing + (obj => handler((T)obj))
                : obj => handler((T)obj);
        }

        public void Publish<T>(T payload)
        {
            if (_handlers.TryGetValue(typeof(T), out var handler))
            {
                handler(payload);
            }
        }
    }
}
