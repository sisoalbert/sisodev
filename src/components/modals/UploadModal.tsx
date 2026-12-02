import React, { useEffect, useState, useRef } from "react";
import type { ChangeEvent } from "react";
import { X } from "lucide-react";
import type { BlogStatus, Visibility } from "../../types";

// Media query hook for responsive behavior
function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(query);
    if (media.matches !== matches) {
      setMatches(media.matches);
    }
    const listener = () => setMatches(media.matches);
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, [matches, query]);

  return matches;
}

interface UploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onPublish?: (e: React.FormEvent) => void;
  title?: string;
  setTitle?: (title: string) => void;
  subTitle?: string;
  setSubTitle?: (subTitle: string) => void;
  imageUrl: string;
  setImageUrl: (imageUrl: string) => void;
  contributors?: string;
  setContributors?: (contributors: string) => void;
  category?: string;
  setCategory?: (category: string) => void;
  categories?: string[];
  tags?: string;
  setTags?: (tags: string) => void;
  status?: BlogStatus;
  setStatus?: (status: BlogStatus) => void;
  visibility?: Visibility;
  setVisibility?: (visibility: Visibility) => void;
  onAddCustomCategory?: (category: string) => void;
}

const UploadModal: React.FC<UploadModalProps> = ({
  isOpen,
  onClose,
  onPublish,
  title,
  setTitle,
  subTitle,
  setSubTitle,
  imageUrl,
  setImageUrl,
  contributors,
  setContributors,
  category,
  setCategory,
  categories = [
    "Technology",
    "Programming",
    "Web Development",
    "AI",
    "Data Science",
    "Machine Learning",
    "DevOps",
    "Design",
    "Other",
  ],
  tags,
  setTags,
  status,
  setStatus,
  visibility,
  setVisibility,
  onAddCustomCategory,
}) => {
  const isMobile = useMediaQuery("(max-width: 640px)");

  // Use category value if passed for initializing custom category input
  useEffect(() => {
    if (category && isOpen) {
      setCustomCategory(category);
    }
  }, [category, isOpen]);

  // Track if defaults have been set to avoid overriding user input
  const [defaultsSet, setDefaultsSet] = useState(false);

  // Set default values only once when modal first opens (from PublishModal)
  useEffect(() => {
    if (isOpen && !defaultsSet) {
      if (!imageUrl && setImageUrl) {
        setImageUrl("");
      }
      if (contributors !== undefined && !contributors && setContributors) {
        setContributors("Anonymous");
      }
      if (category !== undefined && !category && setCategory) {
        setCategory("Web Development");
      }
      if (tags !== undefined && !tags && setTags) {
        setTags("#webdev #javascript #typescript");
      }
      setDefaultsSet(true);
    }
  }, [
    isOpen,
    defaultsSet,
    imageUrl,
    setImageUrl,
    contributors,
    setContributors,
    category,
    setCategory,
    tags,
    setTags,
  ]);
  const [activeTab, setActiveTab] = useState<"url" | "upload">("url");
  const [tempImageUrl, setTempImageUrl] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  // Use selectedFile to create object URL for preview
  useEffect(() => {
    if (selectedFile) {
      const objectUrl = URL.createObjectURL(selectedFile);
      setPreviewUrl(objectUrl);

      // Optional: Set the image URL directly if needed
      // setTempImageUrl(objectUrl);

      return () => URL.revokeObjectURL(objectUrl);
    }
  }, [selectedFile]);
  const [showCustomCategory, setShowCustomCategory] = useState(false);
  const [customCategory, setCustomCategory] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setTempImageUrl(imageUrl || "");
      setActiveTab(imageUrl ? "url" : "upload");
    } else {
      // Reset defaults flag when modal closes
      setDefaultsSet(false);
    }
  }, [isOpen, imageUrl]);

  // Clean up the object URL when component unmounts or when a new file is selected
  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const handleFileSelect = (file: File) => {
    setSelectedFile(file);

    // Create a preview URL for the selected file
    const objectUrl = URL.createObjectURL(file);
    setPreviewUrl(objectUrl);

    // In a real app, you would upload the file to a server here
    // and then set the returned URL as the image URL
    // For now, we're just using the local preview URL
    setTempImageUrl(objectUrl);
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      handleFileSelect(e.target.files[0]);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileSelect(e.dataTransfer.files[0]);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setImageUrl(tempImageUrl);
    if (onPublish) {
      onPublish(e);
    }
    onClose();
  };

  const handleAddCustomCategory = () => {
    if (customCategory.trim() && onAddCustomCategory) {
      onAddCustomCategory(customCategory.trim());
      setCustomCategory("");
      setShowCustomCategory(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: "rgba(0, 0, 0, 0.5)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1000,
      }}
    >
      <div
        style={{
          backgroundColor: "white",
          borderRadius: "0.5rem",
          padding: "2rem",
          width: "90%",
          maxWidth: "8.5in",
          maxHeight: "90vh",
          overflowY: "auto",
          position: "relative",
        }}
      >
        <button
          onClick={onClose}
          style={{
            position: "absolute",
            top: "1rem",
            right: "1rem",
            background: "none",
            border: "none",
            cursor: "pointer",
            color: "#6b7280",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "0.25rem",
          }}
        >
          <X size={20} />
        </button>

        <h2
          style={{
            fontSize: "1.5rem",
            fontWeight: "bold",
            marginBottom: "1.5rem",
            color: "#111827",
            paddingRight: "1.5rem",
          }}
        >
          Basic Information
        </h2>

        <form onSubmit={handleSubmit}>
          {/* Tabs */}
          <div style={{ marginBottom: "1.5rem", display: "flex" }}>
            <button
              type="button"
              onClick={() => setActiveTab("url")}
              style={{
                padding: "0.5rem 1rem",
                backgroundColor: activeTab === "url" ? "#3b82f6" : "#e5e7eb",
                color: activeTab === "url" ? "white" : "#374151",
                border: "none",
                borderTopLeftRadius: "0.375rem",
                borderBottomLeftRadius: "0.375rem",
                cursor: "pointer",
                fontSize: "0.875rem",
                fontWeight: "500",
                flex: "1",
              }}
            >
              Image URL
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("upload")}
              style={{
                padding: "0.5rem 1rem",
                backgroundColor: activeTab === "upload" ? "#3b82f6" : "#e5e7eb",
                color: activeTab === "upload" ? "white" : "#374151",
                border: "none",
                borderTopRightRadius: "0.375rem",
                borderBottomRightRadius: "0.375rem",
                cursor: "pointer",
                fontSize: "0.875rem",
                fontWeight: "500",
                flex: "1",
              }}
            >
              Upload Image
            </button>
          </div>

          {/* URL Input Tab */}
          {activeTab === "url" && (
            <div style={{ marginBottom: "1.5rem" }}>
              <input
                type="url"
                name="imageUrl"
                value={tempImageUrl}
                onChange={(e) => setTempImageUrl(e.target.value)}
                placeholder="https://example.com/image.jpg"
                style={{
                  width: "100%",
                  padding: "0.75rem",
                  border: "1px solid #d1d5db",
                  borderRadius: "0.375rem",
                  fontSize: "0.875rem",
                  marginBottom: "0.5rem",
                }}
              />
              <p
                style={{
                  fontSize: "0.75rem",
                  color: "#6b7280",
                  margin: "0.25rem 0 1rem",
                }}
              >
                Enter a direct link to an image
              </p>

              {tempImageUrl && (
                <div
                  style={{
                    position: "relative",
                    marginTop: "1rem",
                    borderRadius: "0.375rem",
                    overflow: "hidden",
                    minHeight: "200px",
                    display: "flex",
                    justifyContent: "center",
                    alignItems: "center",
                    backgroundColor: "#f3f4f6",
                    border: "1px solid #e5e7eb",
                  }}
                >
                  <img
                    src={tempImageUrl}
                    alt="Preview"
                    style={{
                      maxWidth: "100%",
                      maxHeight: "200px",
                      objectFit: "contain",
                    }}
                    onError={(e) => {
                      const target = e.target as HTMLImageElement;
                      target.style.display = "none";
                    }}
                    onLoad={(e) => {
                      const target = e.target as HTMLImageElement;
                      target.style.display = "block";
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setTempImageUrl("")}
                    style={{
                      position: "absolute",
                      top: "0.5rem",
                      right: "0.5rem",
                      backgroundColor: "#ef4444",
                      color: "white",
                      border: "none",
                      borderRadius: "50%",
                      width: "1.5rem",
                      height: "1.5rem",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                      fontSize: "0.75rem",
                    }}
                  >
                    ×
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Upload Tab */}
          {activeTab === "upload" && (
            <div style={{ marginBottom: "1.5rem" }}>
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                style={{
                  border: `1px dashed ${isDragging ? "#3b82f6" : "#d1d5db"}`,
                  borderRadius: "0.375rem",
                  padding: "2rem 1rem",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: isDragging ? "#eff6ff" : "#f9fafb",
                  cursor: "pointer",
                  minHeight: "200px",
                  textAlign: "center",
                }}
                onClick={() => fileInputRef.current?.click()}
              >
                {previewUrl ? (
                  <div
                    style={{
                      position: "relative",
                      width: "100%",
                      height: "100%",
                      display: "flex",
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                  >
                    <img
                      src={previewUrl}
                      alt="Uploaded file preview"
                      style={{
                        maxWidth: "100%",
                        maxHeight: "180px",
                        objectFit: "contain",
                      }}
                    />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPreviewUrl(null);
                        setSelectedFile(null);
                        setTempImageUrl("");
                      }}
                      style={{
                        position: "absolute",
                        top: "0.5rem",
                        right: "0.5rem",
                        backgroundColor: "#ef4444",
                        color: "white",
                        border: "none",
                        borderRadius: "50%",
                        width: "1.5rem",
                        height: "1.5rem",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                        fontSize: "0.75rem",
                      }}
                    >
                      ×
                    </button>
                  </div>
                ) : (
                  <>
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      style={{
                        width: "2.5rem",
                        height: "2.5rem",
                        color: "#9ca3af",
                        marginBottom: "1rem",
                      }}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
                      />
                    </svg>
                    <div style={{ marginBottom: "0.5rem" }}>
                      <span
                        style={{
                          color: "#3b82f6",
                          fontWeight: "500",
                          cursor: "pointer",
                        }}
                      >
                        Choose file
                      </span>{" "}
                      or drag and drop
                    </div>
                    <p
                      style={{
                        fontSize: "0.75rem",
                        color: "#6b7280",
                        margin: 0,
                      }}
                    >
                      PNG, JPG, GIF up to 10MB
                    </p>
                  </>
                )}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/gif"
                  style={{ display: "none" }}
                  ref={fileInputRef}
                  onChange={handleFileChange}
                />
              </div>
            </div>
          )}

          {/* Title Field */}
          {title !== undefined && setTitle && (
            <div style={{ marginBottom: "1rem" }}>
              <label
                style={{
                  display: "block",
                  fontSize: "0.875rem",
                  fontWeight: "500",
                  marginBottom: "0.5rem",
                  color: "#374151",
                }}
              >
                Title *
              </label>
              <input
                type="text"
                name="title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                style={{
                  width: "100%",
                  padding: "0.5rem",
                  border: "1px solid #d1d5db",
                  borderRadius: "0.375rem",
                  fontSize: "0.875rem",
                }}
              />
            </div>
          )}

          {/* Subtitle Field */}
          {subTitle !== undefined && setSubTitle && (
            <div style={{ marginBottom: "1rem" }}>
              <label
                style={{
                  display: "block",
                  fontSize: "0.875rem",
                  fontWeight: "500",
                  marginBottom: "0.5rem",
                  color: "#374151",
                }}
              >
                Subtitle
              </label>
              <input
                type="text"
                name="subtitle"
                value={subTitle}
                onChange={(e) => setSubTitle(e.target.value)}
                style={{
                  width: "100%",
                  padding: "0.5rem",
                  border: "1px solid #d1d5db",
                  borderRadius: "0.375rem",
                  fontSize: "0.875rem",
                }}
              />
            </div>
          )}

          {/* Contributors Field */}
          {contributors !== undefined && setContributors && (
            <div style={{ marginBottom: "1rem" }}>
              <label
                style={{
                  display: "block",
                  fontSize: "0.875rem",
                  fontWeight: "500",
                  marginBottom: "0.5rem",
                  color: "#374151",
                }}
              >
                Contributors
              </label>
              <input
                type="text"
                name="contributors"
                value={contributors}
                onChange={(e) => setContributors(e.target.value)}
                style={{
                  width: "100%",
                  padding: "0.5rem",
                  border: "1px solid #d1d5db",
                  borderRadius: "0.375rem",
                  fontSize: "0.875rem",
                }}
              />
            </div>
          )}

          {/* Category Section - only show if prop is provided */}
          {setCategory && (
            <div style={{ marginBottom: "1rem" }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: "0.5rem",
                }}
              >
                <label
                  style={{
                    display: "block",
                    fontSize: "0.875rem",
                    fontWeight: "500",
                    color: "#374151",
                  }}
                >
                  Category
                </label>
                {onAddCustomCategory && (
                  <button
                    type="button"
                    onClick={() => setShowCustomCategory(!showCustomCategory)}
                    style={{
                      padding: "0",
                      background: "none",
                      border: "none",
                      color: "#3b82f6",
                      fontSize: "0.875rem",
                      fontWeight: "500",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                    }}
                  >
                    + Add Custom
                  </button>
                )}
              </div>

              {/* Custom Category Input */}
              {showCustomCategory && (
                <div
                  style={{
                    display: "flex",
                    marginBottom: "0.75rem",
                    gap: "0.5rem",
                  }}
                >
                  <input
                    type="text"
                    value={customCategory}
                    onChange={(e) => setCustomCategory(e.target.value)}
                    placeholder="Enter custom category..."
                    style={{
                      flex: 1,
                      padding: "0.5rem 0.75rem",
                      border: "1px solid #d1d5db",
                      borderRadius: "0.375rem",
                      fontSize: "0.875rem",
                    }}
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomCategory}
                    disabled={!customCategory.trim()}
                    style={{
                      padding: "0.5rem 1rem",
                      backgroundColor: "#3b82f6",
                      color: "white",
                      border: "none",
                      borderRadius: "0.375rem",
                      cursor: customCategory.trim() ? "pointer" : "not-allowed",
                      fontSize: "0.875rem",
                      fontWeight: "500",
                      opacity: customCategory.trim() ? 1 : 0.6,
                    }}
                  >
                    Add
                  </button>
                </div>
              )}

              {/* Category Select Dropdown */}
              <select
                name="category"
                value={category || ""}
                onChange={(e) => setCategory(e.target.value)}
                style={{
                  width: "100%",
                  padding: "0.5rem",
                  border: "1px solid #d1d5db",
                  borderRadius: "0.375rem",
                  fontSize: "0.875rem",
                }}
              >
                <option value="">Select a category</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Tags Field */}
          {tags !== undefined && setTags && (
            <div style={{ marginBottom: "1rem" }}>
              <label
                style={{
                  display: "block",
                  fontSize: "0.875rem",
                  fontWeight: "500",
                  marginBottom: "0.5rem",
                  color: "#374151",
                }}
              >
                Tags (comma separated)
              </label>
              <input
                type="text"
                name="tags"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                style={{
                  width: "100%",
                  padding: "0.5rem",
                  border: "1px solid #d1d5db",
                  borderRadius: "0.375rem",
                  fontSize: "0.875rem",
                }}
              />
            </div>
          )}

          {/* Status and Visibility Fields - Row layout that becomes column on small screens */}
          {(status !== undefined && setStatus) ||
          (visibility !== undefined && setVisibility) ? (
            <div
              style={{
                display: "flex",
                gap: "1rem",
                marginBottom: "2rem",
                flexDirection: isMobile ? "column" : "row",
              }}
            >
              {/* Status Field */}
              {status !== undefined && setStatus && (
                <div style={{ flex: 1 }}>
                  <label
                    style={{
                      display: "block",
                      fontSize: "0.875rem",
                      fontWeight: "500",
                      marginBottom: "0.5rem",
                      color: "#374151",
                    }}
                  >
                    Status
                  </label>
                  <select
                    name="status"
                    value={status}
                    onChange={(e) => setStatus(e.target.value as BlogStatus)}
                    style={{
                      width: "100%",
                      padding: "0.5rem",
                      border: "1px solid #d1d5db",
                      borderRadius: "0.375rem",
                      fontSize: "0.875rem",
                    }}
                  >
                    <option value="draft">Draft</option>
                    <option value="published">Published</option>
                    <option value="archived">Archived</option>
                  </select>
                </div>
              )}

              {/* Visibility Field */}
              {visibility !== undefined && setVisibility && (
                <div style={{ flex: 1 }}>
                  <label
                    style={{
                      display: "block",
                      fontSize: "0.875rem",
                      fontWeight: "500",
                      marginBottom: "0.5rem",
                      color: "#374151",
                    }}
                  >
                    Visibility
                  </label>
                  <select
                    name="visibility"
                    value={visibility}
                    onChange={(e) =>
                      setVisibility(e.target.value as Visibility)
                    }
                    style={{
                      width: "100%",
                      padding: "0.5rem",
                      border: "1px solid #d1d5db",
                      borderRadius: "0.375rem",
                      fontSize: "0.875rem",
                    }}
                  >
                    <option value="public">Public</option>
                    <option value="private">Private</option>
                    <option value="unlisted">Unlisted</option>
                  </select>
                </div>
              )}
            </div>
          ) : null}

          <div
            style={{
              display: "flex",
              gap: "0.75rem",
              justifyContent: "flex-end",
              marginTop: "2rem",
              borderTop: "1px solid #e5e7eb",
              paddingTop: "1.5rem",
            }}
          >
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: "0.5rem 1rem",
                backgroundColor: "#f3f4f6",
                color: "#374151",
                border: "none",
                borderRadius: "0.375rem",
                cursor: "pointer",
                fontSize: "0.875rem",
                fontWeight: "500",
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              style={{
                padding: "0.5rem 1rem",
                backgroundColor: "#10b981", // Green color for publish
                color: "white",
                border: "none",
                borderRadius: "0.375rem",
                cursor: "pointer",
                fontSize: "0.875rem",
                fontWeight: "500",
              }}
            >
              Publish
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default UploadModal;
