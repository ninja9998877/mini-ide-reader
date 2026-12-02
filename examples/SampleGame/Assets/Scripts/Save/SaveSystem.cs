using System;
using UnityEngine;

namespace SampleGame.Save
{
    /// <summary>
    /// Writes JSON next to the player prefs folder.
    /// </summary>
    public class SaveSystem
    {
        public string Directory { get; set; } = "saves";

        public string PathFor(int slot)
        {
            return System.IO.Path.Combine(Directory, $"slot{slot}.json");
        }

        public string Serialize(SaveData data)
        {
            return JsonUtility.ToJson(data, true);
        }

        public SaveData Deserialize(string json)
        {
            return JsonUtility.FromJson<SaveData>(json);
        }

        public void Save(SaveData data)
        {
            var path = PathFor(data.Slot);
            System.IO.File.WriteAllText(path, Serialize(data));
        }
    }
}
