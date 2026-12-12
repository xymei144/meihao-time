using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace MeiHaoTime;

public sealed class StoragePathsConfig
{
    public string PrimaryDataDir { get; set; } = "";
    public string SecondSpaceDir { get; set; } = "";
    public string DownloadsDir { get; set; } = "";
}

public static class StoragePaths
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        WriteIndented = true
    };

    public static string AppRoot => AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
    public static bool IsPortable => File.Exists(Path.Combine(AppRoot, ".portable"));
    public static string BaseDataRoot => IsPortable
        ? Path.Combine(AppRoot, "data")
        : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MeiHaoTime");

    public static string ConfigFilePath => IsPortable
        ? Path.Combine(AppRoot, "paths.json")
        : Path.Combine(BaseDataRoot, "paths.json");

    public static string DefaultPrimaryDir => Path.Combine(BaseDataRoot, "primary");
    public static string DefaultSecondDir => Path.Combine(BaseDataRoot, "second");

    public static StoragePathsConfig Load()
    {
        try
        {
            if (!File.Exists(ConfigFilePath)) return new StoragePathsConfig();
            var cfg = JsonSerializer.Deserialize<StoragePathsConfig>(File.ReadAllText(ConfigFilePath), JsonOptions);
            return cfg ?? new StoragePathsConfig();
        }
        catch
        {
            return new StoragePathsConfig();
        }
    }

    public static void Save(StoragePathsConfig cfg)
    {
        var dir = Path.GetDirectoryName(ConfigFilePath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        File.WriteAllText(ConfigFilePath, JsonSerializer.Serialize(cfg, JsonOptions));
    }

    public static StoragePathsConfig ResetToDefaults()
    {
        var cfg = new StoragePathsConfig();
        Save(cfg);
        return cfg;
    }

    public static string ResolveSpaceDir(string space)
    {
        var cfg = Load();
        if (string.Equals(space, "second", StringComparison.OrdinalIgnoreCase))
        {
            return !string.IsNullOrWhiteSpace(cfg.SecondSpaceDir) ? cfg.SecondSpaceDir : DefaultSecondDir;
        }
        return !string.IsNullOrWhiteSpace(cfg.PrimaryDataDir) ? cfg.PrimaryDataDir : DefaultPrimaryDir;
    }

    public static string ResolveDownloadsDir(string space)
    {
        var cfg = Load();
        if (!string.IsNullOrWhiteSpace(cfg.DownloadsDir)) return cfg.DownloadsDir;
        return Path.Combine(ResolveSpaceDir(space), "downloads");
    }
}
