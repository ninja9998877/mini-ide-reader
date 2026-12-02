using System;
using UnityEngine;

namespace SampleGame.Core
{
    /// <summary>
    /// A tiny service table; no DI container, no reflection.
    /// </summary>
    public class ServiceLocator
    {
        private readonly Dictionary<Type, object> _map = new Dictionary<Type, object>();

        public void Register<T>(T service) where T : class
        {
            _map[typeof(T)] = service;
        }

        public T Resolve<T>() where T : class
        {
            return _map.TryGetValue(typeof(T), out var found) ? found as T : null;
        }

        public void Clear()
        {
            _map.Clear();
        }
    }
}
